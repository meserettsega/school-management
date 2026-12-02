const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const EMPTY_SUBJECT_KEY = '000000000000000000000000';
const createId = () => crypto.randomBytes(12).toString('hex');
const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const withTransaction = async (operation) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const mapAttendance = (row, populateSubject = false, populateMarker = false) => ({
  _id: row.id,
  schoolId: row.school_id,
  userId: row.student_id,
  classId: row.class_id,
  subjectId: populateSubject && row.subject_id
    ? { _id: row.subject_id, name: row.subject_name, code: row.subject_code }
    : row.subject_id,
  teacherId: row.teacher_id,
  date: row.date,
  periodStartTime: row.period_start_time,
  periodEndTime: row.period_end_time,
  status: row.status,
  remarks: row.remarks,
  markedBy: populateMarker && row.marker_name
    ? { _id: row.marked_by, name: row.marker_name }
    : row.marked_by,
  markedByModel: row.marked_by_model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const validateStatus = (status) => {
  if (!['Present', 'Absent', 'Leave', 'Late'].includes(status)) {
    throw httpError(400, 'Attendance status must be Present, Absent, Leave, or Late');
  }
};

const listTeacherActivePeriods = async ({
  schoolId,
  teacherId,
  dayOfWeek,
  todayStart,
  todayEnd,
}) => {
  const [teachers] = await getMysqlPool().execute(
    'SELECT id FROM teachers WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1',
    [teacherId, schoolId]
  );
  if (teachers.length === 0) return null;

  const [rows] = await getMysqlPool().execute(
    `SELECT tt.id AS timetable_id, c.id AS class_id, c.standard, c.division,
            slot.subject_id, sub.name AS subject_name, slot.start_time, slot.end_time,
            (SELECT COUNT(*) FROM attendance a
             WHERE a.school_id = tt.school_id AND a.class_id = c.id
               AND a.subject_id = slot.subject_id AND a.date >= ? AND a.date <= ?) AS marked_count,
            (SELECT COUNT(*) FROM students st
             WHERE st.school_id = tt.school_id AND st.class_id = c.id) AS total_students
     FROM timetables tt
     INNER JOIN timetable_slots slot ON slot.timetable_id = tt.id
     INNER JOIN classes c ON c.id = tt.class_id AND c.school_id = tt.school_id
     LEFT JOIN subjects sub ON sub.id = slot.subject_id
     WHERE tt.school_id = ? AND tt.day_of_week = ? AND tt.is_active = TRUE
       AND slot.teacher_id = ? AND slot.is_break = FALSE
     ORDER BY slot.start_time`,
    [todayStart, todayEnd, schoolId, dayOfWeek, teacherId]
  );
  return rows.map((row) => ({
    timetableId: row.timetable_id,
    classId: row.class_id,
    classLabel: `${row.standard} (${row.division})`,
    standard: row.standard,
    division: row.division,
    subjectId: row.subject_id,
    subjectName: row.subject_name || 'Unknown Subject',
    startTime: row.start_time,
    endTime: row.end_time,
    markedCount: Number(row.marked_count),
    totalStudents: Number(row.total_students),
  }));
};

const getPeriodStudents = async ({ schoolId, classId, subjectId, date }) => {
  const [classes] = await getMysqlPool().execute(
    'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
    [classId, schoolId]
  );
  if (classes.length === 0) throw httpError(404, 'Class not found');
  const [students] = await getMysqlPool().execute(
    `SELECT id, name, roll_number, email
     FROM students WHERE school_id = ? AND class_id = ?
     ORDER BY roll_number`,
    [schoolId, classId]
  );
  const queryDate = date ? new Date(date) : new Date();
  const dayStart = new Date(queryDate);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(queryDate);
  dayEnd.setHours(23, 59, 59, 999);
  const [records] = await getMysqlPool().execute(
    `SELECT student_id, status FROM attendance
     WHERE school_id = ? AND class_id = ? AND subject_id <=> ?
       AND date >= ? AND date <= ?`,
    [schoolId, classId, subjectId || null, dayStart, dayEnd]
  );
  const existingMap = {};
  for (const record of records) existingMap[record.student_id] = record.status;
  return {
    students: students.map((row) => ({
      _id: row.id,
      name: row.name,
      rollNumber: row.roll_number,
      email: row.email,
    })),
    existingMap,
  };
};

const upsertAttendance = async (executor, {
  schoolId,
  studentId,
  classId,
  subjectId,
  date,
  status,
  remarks,
  teacherId,
  periodStartTime,
  periodEndTime,
  markedBy,
  markedByModel,
  updateClassId = true,
}) => {
  validateStatus(status);
  const [students] = await executor.execute(
    'SELECT id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
    [studentId, schoolId]
  );
  if (students.length === 0) throw httpError(404, 'Student not found');
  if (classId) {
    const [classes] = await executor.execute(
      'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
      [classId, schoolId]
    );
    if (classes.length === 0) throw httpError(404, 'Class not found');
  }
  if (subjectId) {
    const [subjects] = await executor.execute(
      'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
      [subjectId, schoolId]
    );
    if (subjects.length === 0) throw httpError(404, 'Subject not found');
  }

  const duplicateUpdates = [
    ...(updateClassId ? ['class_id = VALUES(class_id)'] : []),
    'teacher_id = VALUES(teacher_id)',
    'period_start_time = VALUES(period_start_time)',
    'period_end_time = VALUES(period_end_time)',
    'status = VALUES(status)',
    'remarks = VALUES(remarks)',
    'marked_by = VALUES(marked_by)',
    'marked_by_model = VALUES(marked_by_model)',
    'updated_at = CURRENT_TIMESTAMP(3)',
  ];
  await executor.execute(
    `INSERT INTO attendance
       (id, school_id, student_id, class_id, subject_id, teacher_id, subject_key, date,
        period_start_time, period_end_time, status, remarks, marked_by, marked_by_model,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE ${duplicateUpdates.join(', ')}`,
    [
      createId(),
      schoolId,
      studentId,
      classId || null,
      subjectId || null,
      teacherId || null,
      subjectId || EMPTY_SUBJECT_KEY,
      date,
      periodStartTime || null,
      periodEndTime || null,
      status,
      remarks || null,
      markedBy || null,
      markedByModel || null,
    ]
  );
};

const markPeriodAttendance = async ({ schoolId, teacherId, data }) => {
  await withTransaction(async (connection) => {
    for (const entry of data.attendanceData) {
      await upsertAttendance(connection, {
        schoolId,
        studentId: entry.studentId,
        classId: data.classId,
        subjectId: data.subjectId,
        date: data.date,
        status: entry.status,
        teacherId,
        periodStartTime: data.startTime,
        periodEndTime: data.endTime,
        markedBy: teacherId,
        markedByModel: 'Teacher',
      });
    }
  });
  return data.attendanceData.length;
};

const getMyAttendance = async ({ schoolId, studentId, startDate, endDate }) => {
  const [students] = await getMysqlPool().execute(
    'SELECT id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
    [studentId, schoolId]
  );
  if (students.length === 0) throw httpError(404, 'Student not found');

  const conditions = ['a.school_id = ?', 'a.student_id = ?'];
  const params = [schoolId, studentId];
  if (startDate && endDate) {
    conditions.push('a.date >= ? AND a.date <= ?');
    params.push(new Date(startDate), new Date(endDate));
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT a.*, s.name AS subject_name, s.code AS subject_code
     FROM attendance a LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE ${conditions.join(' AND ')} ORDER BY a.date DESC`,
    params
  );
  const records = rows.map((row) => mapAttendance(row, true));
  const grouped = {};
  for (const record of records) {
    const dateKey = new Date(record.date).toISOString().split('T')[0];
    if (!grouped[dateKey]) grouped[dateKey] = [];
    grouped[dateKey].push({
      _id: record._id,
      subjectName: record.subjectId?.name || 'General',
      subjectCode: record.subjectId?.code || '',
      status: record.status,
      periodStartTime: record.periodStartTime,
      periodEndTime: record.periodEndTime,
    });
  }
  const total = records.length;
  const present = records.filter((record) => record.status === 'Present').length;
  const absent = records.filter((record) => record.status === 'Absent').length;
  return {
    grouped,
    stats: {
      total,
      present,
      absent,
      percentage: total ? ((present / total) * 100).toFixed(1) : '0.0',
    },
  };
};

const listStudentAttendance = async ({ schoolId, studentId, startDate, endDate }) => {
  const conditions = ['a.school_id = ?', 'a.student_id = ?'];
  const params = [schoolId, studentId];
  if (startDate && endDate) {
    conditions.push('a.date >= ? AND a.date <= ?');
    params.push(new Date(startDate), new Date(endDate));
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT a.*, s.name AS subject_name, s.code AS subject_code
     FROM attendance a LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE ${conditions.join(' AND ')} ORDER BY a.date DESC`,
    params
  );
  return rows.map((row) => mapAttendance(row, true));
};

const updateAttendance = async ({ schoolId, attendanceId, status, remarks, userId }) => {
  validateStatus(status);
  const [result] = await getMysqlPool().execute(
    `UPDATE attendance
     SET status = ?, remarks = ?, marked_by = ?, marked_by_model = 'User',
         updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ? AND school_id = ?`,
    [status, remarks || null, userId, attendanceId, schoolId]
  );
  if (result.affectedRows === 0) {
    const [rows] = await getMysqlPool().execute(
      'SELECT id FROM attendance WHERE id = ? AND school_id = ? LIMIT 1',
      [attendanceId, schoolId]
    );
    if (rows.length === 0) throw httpError(404, 'Attendance record not found');
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT a.*, s.name AS subject_name
     FROM attendance a LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE a.id = ? AND a.school_id = ? LIMIT 1`,
    [attendanceId, schoolId]
  );
  return mapAttendance(rows[0], true);
};

const markLegacyAttendance = async ({
  schoolId,
  studentId,
  classId,
  date,
  status,
  remarks,
  markedBy,
  role,
}) => withTransaction(async (connection) => {
  await upsertAttendance(connection, {
    schoolId,
    studentId,
    classId,
    subjectId: null,
    date,
    status,
    remarks,
    markedBy,
    markedByModel: role === 'teacher' ? 'Teacher' : 'User',
    updateClassId: false,
  });
  const [rows] = await connection.execute(
    `SELECT a.*, s.name AS subject_name
     FROM attendance a LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE a.school_id = ? AND a.student_id = ? AND a.subject_key = ?
       AND a.date = ? LIMIT 1`,
    [schoolId, studentId, EMPTY_SUBJECT_KEY, date]
  );
  return rows[0] ? mapAttendance(rows[0], true) : null;
});

const markClassAttendance = async ({ schoolId, classId, date, entries, markedBy, role }) =>
  withTransaction(async (connection) => {
    const [classes] = await connection.execute(
      'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
      [classId, schoolId]
    );
    if (classes.length === 0) throw httpError(404, 'Class not found');
    for (const entry of entries) {
      await upsertAttendance(connection, {
        schoolId,
        studentId: entry.userId,
        classId,
        date,
        status: entry.status,
        remarks: entry.remarks,
        markedBy,
        markedByModel: role === 'teacher' ? 'Teacher' : 'User',
      });
    }
    return entries.length;
  });

const saveSingleAttendance = async ({
  schoolId,
  studentId,
  classId,
  subjectId,
  date,
  status,
  remarks,
  markedBy,
  markedByModel,
}) => withTransaction(async (connection) => {
  await upsertAttendance(connection, {
    schoolId,
    studentId,
    classId,
    subjectId,
    date,
    status,
    remarks,
    markedBy,
    markedByModel,
  });
  const [rows] = await connection.execute(
    `SELECT a.*, s.name AS subject_name
     FROM attendance a LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE a.school_id = ? AND a.student_id = ? AND a.subject_key = ?
       AND a.date = ? LIMIT 1`,
    [schoolId, studentId, subjectId || EMPTY_SUBJECT_KEY, date]
  );
  return rows[0] ? mapAttendance(rows[0], true) : null;
});

const getUserAttendance = async ({ schoolId, userId, startDate, endDate, pageValue, limitValue }) => {
  const pageParsed = Number.parseInt(pageValue, 10);
  const limitParsed = Number.parseInt(limitValue, 10);
  const page = Number.isInteger(pageParsed) && pageParsed > 0 ? pageParsed : 1;
  const limit = Number.isInteger(limitParsed) && limitParsed > 0 ? Math.min(limitParsed, 1000) : 100;
  const conditions = ['a.school_id = ?', 'a.student_id = ?'];
  const params = [schoolId, userId];
  if (startDate && endDate) {
    conditions.push('a.date >= ? AND a.date <= ?');
    params.push(startDate, endDate);
  }
  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [totals]] = await Promise.all([
    pool.execute(
      `SELECT a.*, s.name AS subject_name, s.code AS subject_code,
              COALESCE(u.name, t.name) AS marker_name
       FROM attendance a
       LEFT JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN users u ON a.marked_by_model = 'User' AND u.id = a.marked_by
       LEFT JOIN teachers t ON a.marked_by_model = 'Teacher' AND t.id = a.marked_by
       WHERE ${where} ORDER BY a.date DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM attendance a WHERE ${where}`, params),
  ]);
  const attendance = rows.map((row) => mapAttendance(row, true, true));
  const present = attendance.filter((record) => record.status === 'Present').length;
  const absent = attendance.filter((record) => record.status === 'Absent').length;
  const total = attendance.length;
  return {
    attendance,
    stats: {
      total,
      present,
      absent,
      percentage: total ? ((present / total) * 100).toFixed(2) : 0,
    },
    totalRecords: Number(totals[0]?.total || 0),
  };
};

const getClassAttendanceReport = async ({ schoolId, classId, startDate, endDate }) => {
  const conditions = ['s.school_id = ?', 's.class_id = ?'];
  const params = [];
  const dateConditions = [];
  if (startDate && endDate) {
    dateConditions.push('a.date >= ? AND a.date <= ?');
    params.push(startDate, endDate);
  }
  params.push(schoolId, classId);
  const attendanceJoin = dateConditions.length ? ` AND ${dateConditions.join(' AND ')}` : '';
  const [rows] = await getMysqlPool().execute(
    `SELECT s.id AS student_id, s.name, s.roll_number,
            COUNT(a.id) AS total_days,
            SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) AS present_days
     FROM students s
     LEFT JOIN attendance a ON a.student_id = s.id AND a.school_id = s.school_id${attendanceJoin}
     WHERE ${conditions.join(' AND ')}
     GROUP BY s.id, s.name, s.roll_number
     ORDER BY s.roll_number`,
    params
  );
  return rows.map((row) => {
    const totalDays = Number(row.total_days);
    const presentDays = Number(row.present_days || 0);
    return {
      studentId: row.student_id,
      name: row.name,
      rollNumber: row.roll_number,
      totalDays,
      presentDays,
      percentage: totalDays ? ((presentDays / totalDays) * 100).toFixed(2) : 0,
    };
  });
};

module.exports = {
  getClassAttendanceReport,
  getMyAttendance,
  getPeriodStudents,
  getTeacherActivePeriods: listTeacherActivePeriods,
  getUserAttendance,
  listStudentAttendance,
  markClassAttendance,
  markLegacyAttendance,
  markPeriodAttendance,
  saveSingleAttendance,
  updateAttendance,
};
