const { getMysqlPool } = require('../config/mysqlDatabase');

const startOfDay = (date) => {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
};

const mapClass = (row) => row.class_id ? {
  _id: row.class_id,
  standard: row.standard,
  division: row.division,
} : null;

const getAdminStats = async (schoolId) => {
  const pool = getMysqlPool();
  const today = startOfDay(new Date());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const trendStart = new Date(today);
  trendStart.setDate(trendStart.getDate() - 9);

  const [
    [counts],
    [todayRows],
    [attendanceDays],
    [gradeRows],
    [admissionRows],
    [examRows],
    [eventRows],
    [feeStructures],
    [feeRows],
  ] = await Promise.all([
    pool.execute(
      `SELECT
         (SELECT COUNT(*) FROM students WHERE school_id = ?) AS total_students,
         (SELECT COUNT(*) FROM teachers WHERE school_id = ?) AS total_teachers,
         (SELECT COUNT(*) FROM families WHERE school_id = ?) AS total_families,
         (SELECT COUNT(*) FROM classes WHERE school_id = ?) AS total_classes,
         (SELECT COUNT(*) FROM attendance WHERE school_id = ?) AS total_attendance,
         (SELECT COUNT(*) FROM complaints WHERE school_id = ? AND status = 'Pending') AS pending_complaints`,
      [schoolId, schoolId, schoolId, schoolId, schoolId, schoolId]
    ),
    pool.execute(
      'SELECT status FROM attendance WHERE school_id = ? AND date >= ? AND date < ?',
      [schoolId, today, tomorrow]
    ),
    pool.execute(
      `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS day, COUNT(*) AS total,
              SUM(status = 'Present') AS present
       FROM attendance WHERE school_id = ? AND date >= ? AND date < ?
       GROUP BY DATE_FORMAT(date, '%Y-%m-%d') ORDER BY day`,
      [schoolId, trendStart, tomorrow]
    ),
    pool.execute(
      `SELECT COALESCE(classes.standard, 'Unassigned') AS name, COUNT(*) AS value
       FROM students LEFT JOIN classes
         ON classes.id = students.class_id AND classes.school_id = students.school_id
       WHERE students.school_id = ?
       GROUP BY COALESCE(classes.standard, 'Unassigned') ORDER BY name`,
      [schoolId]
    ),
    pool.execute(
      `SELECT students.id, students.name, students.first_name, students.last_name,
              students.roll_number, students.admission_date, students.created_at,
              students.class_id, classes.standard, classes.division
       FROM students
       LEFT JOIN classes ON classes.id = students.class_id AND classes.school_id = students.school_id
       WHERE students.school_id = ?
       ORDER BY students.created_at DESC LIMIT 5`,
      [schoolId]
    ),
    pool.execute(
      `SELECT exams.*, classes.standard, classes.division
       FROM exams
       LEFT JOIN classes ON classes.id = exams.class_id AND classes.school_id = exams.school_id
       WHERE exams.school_id = ? AND exams.date >= ?
       ORDER BY exams.date ASC LIMIT 5`,
      [schoolId, today]
    ),
    pool.execute(
      `SELECT id, name, event_type, start_date, end_date, location
       FROM events WHERE school_id = ? AND start_date >= ?
       ORDER BY start_date ASC LIMIT 5`,
      [schoolId, today]
    ),
    pool.execute(
      'SELECT standard, total_amount, q1_amount, q2_amount, q3_amount, q4_amount FROM fee_structures WHERE school_id = ?',
      [schoolId]
    ),
    pool.execute(
      `SELECT classes.standard, student_fees.q1_status, student_fees.q2_status,
              student_fees.q3_status, student_fees.q4_status
       FROM student_fees
       INNER JOIN classes ON classes.id = student_fees.class_id
         AND classes.school_id = student_fees.school_id
       WHERE student_fees.school_id = ?`,
      [schoolId]
    ),
  ]);

  const dailyRows = new Map(attendanceDays.map((row) => [row.day, row]));
  const attendanceTrend = Array.from({ length: 10 }, (_, index) => {
    const date = new Date(trendStart);
    date.setDate(date.getDate() + index);
    const key = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-');
    const day = dailyRows.get(key);
    const total = Number(day?.total || 0);
    return {
      date: key,
      label: date.toLocaleDateString('en', { weekday: 'short', day: 'numeric' }),
      percentage: total ? Math.round((Number(day.present) / total) * 100) : null,
      recorded: total,
    };
  });

  const structureByStandard = new Map(feeStructures.map((row) => [row.standard, row]));
  const feeSummary = feeRows.reduce((summary, row) => {
    const structure = structureByStandard.get(row.standard);
    if (!structure) return summary;
    const statuses = [row.q1_status, row.q2_status, row.q3_status, row.q4_status];
    const amounts = [
      structure.q1_amount,
      structure.q2_amount,
      structure.q3_amount,
      structure.q4_amount,
    ];
    summary.expected += Number(structure.total_amount || 0);
    statuses.forEach((status, index) => {
      if (status === 'Paid') summary.collected += Number(amounts[index] || 0);
    });
    summary.trackedRecords += 1;
    if (statuses.some((status) => status !== 'Paid')) summary.pendingRecords += 1;
    return summary;
  }, { expected: 0, collected: 0, trackedRecords: 0, pendingRecords: 0 });

  const todayAttendance = todayRows.length;
  const presentToday = todayRows.filter((row) => row.status === 'Present').length;
  return {
    stats: {
      totalStudents: Number(counts[0].total_students),
      totalTeachers: Number(counts[0].total_teachers),
      totalFamilies: Number(counts[0].total_families),
      totalClasses: Number(counts[0].total_classes),
      totalAttendance: Number(counts[0].total_attendance),
      pendingComplaints: Number(counts[0].pending_complaints),
      todayAttendance,
      todayAttendancePercentage: todayAttendance
        ? Math.round((presentToday / todayAttendance) * 100)
        : null,
    },
    attendanceTrend,
    studentsByGrade: gradeRows.map((row) => ({ name: row.name, value: Number(row.value) })),
    recentAdmissions: admissionRows.map((row) => ({
      _id: row.id,
      name: row.name,
      firstName: row.first_name,
      lastName: row.last_name,
      rollNumber: row.roll_number,
      admissionDate: row.admission_date,
      createdAt: row.created_at,
      classId: mapClass(row),
    })),
    upcomingExams: examRows.map((row) => ({
      _id: row.id,
      schoolId: row.school_id,
      name: row.name,
      classId: row.standard === null ? null : {
        _id: row.class_id,
        standard: row.standard,
        division: row.division,
      },
      subjectId: row.subject_id,
      date: row.date,
      startTime: row.start_time,
      endTime: row.end_time,
      totalMarks: Number(row.total_marks),
      passingMarks: Number(row.passing_marks),
      duration: row.duration,
    })),
    upcomingEvents: eventRows.map((row) => ({
      _id: row.id,
      name: row.name,
      eventType: row.event_type,
      startDate: row.start_date,
      endDate: row.end_date,
      location: row.location,
    })),
    feeSummary,
  };
};

const getTeacherStats = async ({ schoolId, teacherId }) => {
  const pool = getMysqlPool();
  const [teacherRows] = await pool.execute(
    `SELECT id, is_class_teacher, class_teacher_of, employee_status, is_active
     FROM teachers WHERE id = ? AND school_id = ? LIMIT 1`,
    [teacherId, schoolId]
  );
  if (!teacherRows.length) return null;
  const teacher = teacherRows[0];
  const [assignmentQueryRows, classTeacherRows] = await Promise.all([
    pool.execute(
      `SELECT classes.id AS class_id, classes.standard, classes.division,
              subjects.id AS subject_id, subjects.name AS subject_name, subjects.code AS subject_code
       FROM teacher_subject_class_assignments
       INNER JOIN classes ON classes.id = teacher_subject_class_assignments.class_id
       INNER JOIN subjects ON subjects.id = teacher_subject_class_assignments.subject_id
       WHERE teacher_subject_class_assignments.teacher_id = ?
         AND classes.school_id = ? AND subjects.school_id = ?
       ORDER BY classes.standard, classes.division, subjects.name`,
      [teacherId, schoolId, schoolId]
    ),
    teacher.is_class_teacher && teacher.class_teacher_of
      ? pool.execute(
        'SELECT id, standard, division FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [teacher.class_teacher_of, schoolId]
      )
      : Promise.resolve([[]]),
  ]);

  const assignmentsByKey = new Map();
  for (const row of assignmentQueryRows[0]) {
    const assignment = {
      classId: row.class_id,
      classLabel: `Grade ${row.standard}${row.division ? ` - ${row.division}` : ''}`,
      subjectId: row.subject_id,
      subjectName: row.subject_name,
      subjectCode: row.subject_code,
    };
    assignmentsByKey.set(`${row.class_id}:${row.subject_id}`, assignment);
  }
  if (classTeacherRows[0].length) {
    const row = classTeacherRows[0][0];
    assignmentsByKey.set(`${row.id}:`, {
      classId: row.id,
      classLabel: `Grade ${row.standard}${row.division ? ` - ${row.division}` : ''}`,
      subjectId: null,
      subjectName: 'Class attendance',
      subjectCode: '',
    });
  }
  const assignments = [...assignmentsByKey.values()];
  const classIds = [...new Set(assignments.map((row) => String(row.classId)))];
  let studentCounts = [];
  let timetableRows = [];
  let attendanceRows = [];
  let homeworkRows = [];
  let totalStudentRows = [];
  if (classIds.length) {
    const placeholders = classIds.map(() => '?').join(', ');
    [
      [studentCounts],
      [timetableRows],
      [attendanceRows],
      [homeworkRows],
      [totalStudentRows],
    ] = await Promise.all([
      pool.execute(
        `SELECT class_id, COUNT(*) AS total FROM students
         WHERE school_id = ? AND class_id IN (${placeholders}) GROUP BY class_id`,
        [schoolId, ...classIds]
      ),
      pool.execute(
        `SELECT timetables.class_id, timetable_slots.subject_id, COUNT(*) AS total
         FROM timetables INNER JOIN timetable_slots ON timetable_slots.timetable_id = timetables.id
         WHERE timetables.school_id = ? AND timetables.is_active = 1
           AND timetable_slots.teacher_id = ? AND timetable_slots.is_break = 0
           AND timetables.class_id IN (${placeholders})
         GROUP BY timetables.class_id, timetable_slots.subject_id`,
        [schoolId, teacherId, ...classIds]
      ),
      pool.execute(
        `SELECT class_id, subject_id, status FROM attendance
         WHERE school_id = ? AND class_id IN (${placeholders})
           AND (teacher_id = ? OR (marked_by = ? AND marked_by_model = 'Teacher'))`,
        [schoolId, ...classIds, teacherId, teacherId]
      ),
      pool.execute(
        `SELECT id, class_id, subject_id, title, due_date, total_students, submitted_count
         FROM homework WHERE school_id = ? AND teacher_id = ?`,
        [schoolId, teacherId]
      ),
      pool.execute(
        `SELECT COUNT(DISTINCT id) AS total FROM students
         WHERE school_id = ? AND class_id IN (${placeholders})`,
        [schoolId, ...classIds]
      ),
    ]);
  }

  const studentCountByClass = new Map(studentCounts.map((row) => [row.class_id, Number(row.total)]));
  const periodsByAssignment = new Map(timetableRows.map((row) => [
    `${row.class_id}:${row.subject_id || ''}`,
    Number(row.total),
  ]));
  const attendanceByAssignment = new Map();
  for (const row of attendanceRows) {
    const key = `${row.class_id}:${row.subject_id || ''}`;
    const summary = attendanceByAssignment.get(key) || { total: 0, present: 0 };
    summary.total += 1;
    if (row.status === 'Present') summary.present += 1;
    attendanceByAssignment.set(key, summary);
  }

  const assignmentRows = assignments.map((assignment) => {
    const key = `${assignment.classId}:${assignment.subjectId || ''}`;
    const attendance = attendanceByAssignment.get(key);
    return {
      ...assignment,
      studentCount: studentCountByClass.get(String(assignment.classId)) || 0,
      periodsPerWeek: periodsByAssignment.get(key) || 0,
      attendancePercentage: attendance?.total
        ? Math.round((attendance.present / attendance.total) * 100)
        : null,
      attendanceRecords: attendance?.total || 0,
    };
  });
  const today = startOfDay(new Date());
  const upcomingHomework = homeworkRows.filter((row) => new Date(row.due_date) >= today);
  const outstandingSubmissions = homeworkRows.reduce(
    (total, row) => total + Math.max(0, Number(row.total_students || 0) - Number(row.submitted_count || 0)),
    0
  );
  const attendanceTotal = attendanceRows.length;
  const presentTotal = attendanceRows.filter((row) => row.status === 'Present').length;

  return {
    stats: {
      totalStudents: Number(totalStudentRows[0]?.total || 0),
      assignedClasses: classIds.length,
      assignedSubjects: new Set(assignments.map((row) => row.subjectName)).size,
      periodsPerWeek: assignmentRows.reduce((total, row) => total + row.periodsPerWeek, 0),
      attendancePercentage: attendanceTotal ? Math.round((presentTotal / attendanceTotal) * 100) : null,
      attendanceRecords: attendanceTotal,
      upcomingHomework: upcomingHomework.length,
      outstandingSubmissions,
    },
    assignments: assignmentRows,
    teacherStatus: teacher.employee_status || (teacher.is_active ? 'Active' : 'Inactive'),
  };
};

const getStudentStats = async ({ schoolId, studentId }) => {
  const pool = getMysqlPool();
  const [studentRows] = await pool.execute(
    'SELECT class_id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
    [studentId, schoolId]
  );
  if (!studentRows.length) return null;
  const classId = studentRows[0].class_id;
  const now = new Date();
  const today = startOfDay(now);
  const [
    [attendanceRows],
    [marksRows],
    [homeworkRows],
    [examRows],
  ] = await Promise.all([
    pool.execute(
      `SELECT COUNT(*) AS total, SUM(status = 'Present') AS present
       FROM attendance WHERE school_id = ? AND student_id = ?`,
      [schoolId, studentId]
    ),
    pool.execute(
      'SELECT AVG(percentage) AS average FROM marks WHERE school_id = ? AND student_id = ?',
      [schoolId, studentId]
    ),
    pool.execute(
      'SELECT COUNT(*) AS total FROM homework WHERE school_id = ? AND class_id = ? AND due_date >= ?',
      [schoolId, classId, now]
    ),
    pool.execute(
      'SELECT COUNT(*) AS total FROM exams WHERE school_id = ? AND class_id = ? AND date >= ?',
      [schoolId, classId, today]
    ),
  ]);
  const attendanceTotal = Number(attendanceRows[0].total || 0);
  const present = Number(attendanceRows[0].present || 0);
  const average = marksRows[0].average === null ? 0 : Number(marksRows[0].average);
  return {
    stats: {
      attendancePercentage: attendanceTotal ? ((present / attendanceTotal) * 100).toFixed(2) : 0,
      averageMarks: marksRows[0].average === null ? 0 : average.toFixed(2),
      pendingHomework: Number(homeworkRows[0].total),
      upcomingExams: Number(examRows[0].total),
    },
  };
};

const getAnalytics = async (schoolId) => {
  const pool = getMysqlPool();
  const [[marks], [attendance], [complaints]] = await Promise.all([
    pool.execute(
      'SELECT id, percentage, created_at FROM marks WHERE school_id = ? ORDER BY created_at',
      [schoolId]
    ),
    pool.execute(
      'SELECT id, date, status FROM attendance WHERE school_id = ? ORDER BY date',
      [schoolId]
    ),
    pool.execute(
      'SELECT id, status, created_at FROM complaints WHERE school_id = ? ORDER BY created_at',
      [schoolId]
    ),
  ]);
  return {
    performance: marks.map((row) => ({
      _id: row.id,
      percentage: row.percentage === null ? null : Number(row.percentage),
      createdAt: row.created_at,
    })),
    attendance: attendance.map((row) => ({
      _id: row.id,
      date: row.date,
      status: row.status,
    })),
    complaints: complaints.map((row) => ({
      _id: row.id,
      status: row.status,
      createdAt: row.created_at,
    })),
  };
};

module.exports = {
  getAdminStats,
  getAnalytics,
  getStudentStats,
  getTeacherStats,
};
