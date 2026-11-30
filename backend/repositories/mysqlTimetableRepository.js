const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const createId = () => crypto.randomBytes(12).toString('hex');
const currentAcademicYear = () => {
  const year = new Date().getFullYear();
  return `${year}-${year + 1}`;
};

const getConfig = async (schoolId) => {
  const pool = getMysqlPool();
  const [rows] = await pool.execute(
    `SELECT id, school_id, school_start_time, school_end_time,
            lecture_duration_minutes, academic_year, created_at, updated_at
     FROM timetable_configs WHERE school_id = ? LIMIT 1`,
    [schoolId]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  const [[workingDays], [breaks]] = await Promise.all([
    pool.execute(
      `SELECT day_of_week FROM timetable_working_days WHERE config_id = ?
       ORDER BY FIELD(day_of_week, 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')`,
      [row.id]
    ),
    pool.execute(
      'SELECT name, start_time, end_time FROM timetable_breaks WHERE config_id = ? ORDER BY start_time',
      [row.id]
    ),
  ]);
  return {
    _id: row.id,
    schoolId: row.school_id,
    schoolStartTime: row.school_start_time,
    schoolEndTime: row.school_end_time,
    lectureDurationMinutes: Number(row.lecture_duration_minutes),
    workingDays: workingDays.map((day) => day.day_of_week),
    breaks: breaks.map((breakRow) => ({
      name: breakRow.name,
      startTime: breakRow.start_time,
      endTime: breakRow.end_time,
    })),
    academicYear: row.academic_year,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const saveConfig = async (schoolId, data) => {
  const connection = await getMysqlPool().getConnection();
  const configId = createId();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO timetable_configs
        (id, school_id, school_start_time, school_end_time, lecture_duration_minutes,
         academic_year, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE
         school_start_time = VALUES(school_start_time),
         school_end_time = VALUES(school_end_time),
         lecture_duration_minutes = VALUES(lecture_duration_minutes),
         academic_year = VALUES(academic_year),
         updated_at = CURRENT_TIMESTAMP(3)`,
      [
        configId,
        schoolId,
        data.schoolStartTime || '08:00',
        data.schoolEndTime || '14:00',
        Number(data.lectureDurationMinutes) || 45,
        data.academicYear || currentAcademicYear(),
      ]
    );
    const [configRows] = await connection.execute(
      'SELECT id FROM timetable_configs WHERE school_id = ? LIMIT 1',
      [schoolId]
    );
    const savedConfigId = configRows[0].id;
    await connection.execute('DELETE FROM timetable_working_days WHERE config_id = ?', [savedConfigId]);
    await connection.execute('DELETE FROM timetable_breaks WHERE config_id = ?', [savedConfigId]);
    const workingDays = Array.isArray(data.workingDays)
      ? [...new Set(data.workingDays.filter((day) => days.includes(day)))]
      : days.slice(0, 5);
    for (const day of workingDays) {
      await connection.execute(
        'INSERT INTO timetable_working_days (config_id, day_of_week) VALUES (?, ?)',
        [savedConfigId, day]
      );
    }
    for (const breakRow of Array.isArray(data.breaks) ? data.breaks : []) {
      if (!breakRow.startTime || !breakRow.endTime) continue;
      await connection.execute(
        'INSERT INTO timetable_breaks (config_id, name, start_time, end_time) VALUES (?, ?, ?, ?)',
        [savedConfigId, breakRow.name || 'Break', breakRow.startTime, breakRow.endTime]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getConfig(schoolId);
};

const listTimetables = async ({ schoolId, classId }) => {
  const pool = getMysqlPool();
  const classFilter = classId ? 'AND timetables.class_id = ?' : '';
  const values = classId ? [schoolId, classId] : [schoolId];
  const [rows] = await pool.execute(
    `SELECT timetables.id AS timetable_id, timetables.school_id,
            timetables.class_id, timetables.day_of_week, timetables.academic_year,
            timetables.is_active, timetables.created_at, timetables.updated_at,
            classes.standard AS class_standard, classes.division AS class_division,
            timetable_slots.id AS slot_id, timetable_slots.start_time, timetable_slots.end_time,
            timetable_slots.subject_id, subjects.name AS subject_name, subjects.code AS subject_code,
            timetable_slots.teacher_id, teachers.name AS teacher_name,
            timetable_slots.is_break, timetable_slots.break_name, timetable_slots.room
     FROM timetables
     INNER JOIN classes ON classes.id = timetables.class_id
       AND classes.school_id = timetables.school_id
     LEFT JOIN timetable_slots ON timetable_slots.timetable_id = timetables.id
     LEFT JOIN subjects ON subjects.id = timetable_slots.subject_id
       AND subjects.school_id = timetables.school_id
     LEFT JOIN teachers ON teachers.id = timetable_slots.teacher_id
       AND teachers.school_id = timetables.school_id
     WHERE timetables.school_id = ? ${classFilter}
     ORDER BY FIELD(timetables.day_of_week, 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'),
              timetable_slots.start_time`,
    values
  );
  const timetableMap = new Map();
  for (const row of rows) {
    let timetable = timetableMap.get(row.timetable_id);
    if (!timetable) {
      timetable = {
        _id: row.timetable_id,
        schoolId: row.school_id,
        classId: classId
          ? row.class_id
          : {
              _id: row.class_id,
              standard: row.class_standard,
              division: row.class_division,
            },
        dayOfWeek: row.day_of_week,
        academicYear: row.academic_year,
        isActive: Boolean(row.is_active),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        slots: [],
      };
      timetableMap.set(row.timetable_id, timetable);
    }
    if (row.slot_id === null) continue;
    timetable.slots.push({
      _id: row.slot_id,
      startTime: row.start_time,
      endTime: row.end_time,
      subjectId: row.subject_id
        ? { _id: row.subject_id, name: row.subject_name, code: row.subject_code }
        : null,
      teacherId: row.teacher_id ? { _id: row.teacher_id, name: row.teacher_name } : null,
      isBreak: Boolean(row.is_break),
      breakName: row.break_name,
      room: row.room,
    });
  }
  return Array.from(timetableMap.values());
};

module.exports = { getConfig, listTimetables, saveConfig };
