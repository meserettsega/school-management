const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');
const { createClass, createSubject } = require('./mysqlAcademicRepository');

const createId = () => crypto.randomBytes(12).toString('hex');
const parsePositiveInteger = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const mapSubmission = (row) => ({
  studentId: row.student_id,
  fileUrl: row.file_url,
  submittedDate: row.submitted_date,
  status: row.status,
  reasonForMissing: row.reason_for_missing,
  ...(row.marks === null ? {} : { marks: Number(row.marks) }),
  feedback: row.feedback,
});

const mapHomework = (row) => ({
  _id: row.id,
  schoolId: row.school_id,
  classId: row.class_id ? {
    _id: row.class_id,
    standard: row.class_standard,
    division: row.class_division,
  } : row.class_id,
  subjectId: row.subject_id ? { _id: row.subject_id, name: row.subject_name } : row.subject_id,
  teacherId: row.teacher_id ? { _id: row.teacher_id, name: row.teacher_name } : row.teacher_id,
  title: row.title,
  description: row.description,
  fileUrl: row.file_url,
  dueDate: row.due_date,
  totalStudents: row.total_students === null ? null : Number(row.total_students),
  submittedCount: Number(row.submitted_count || 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  submissions: [],
});

const loadHomeworkRows = async ({ schoolId, homeworkId, classId, subjectId, studentClassId, page, limit }) => {
  const pool = getMysqlPool();
  const where = ['homework.school_id = ?'];
  const params = [schoolId];

  if (homeworkId) {
    where.push('homework.id = ?');
    params.push(homeworkId);
  }
  if (classId || studentClassId) {
    where.push('homework.class_id = ?');
    params.push(classId || studentClassId);
  }
  if (subjectId) {
    where.push('homework.subject_id = ?');
    params.push(subjectId);
  }

  const safePage = parsePositiveInteger(page, 1);
  const safeLimit = parsePositiveInteger(limit, 10);
  const paginationSql = page === undefined ? '' : 'LIMIT ? OFFSET ?';
  const queryParams = page === undefined
    ? params
    : [...params, safeLimit, (safePage - 1) * safeLimit];
  const [rows] = await pool.execute(
    `SELECT homework.*, classes.standard AS class_standard, classes.division AS class_division,
            subjects.name AS subject_name, teachers.name AS teacher_name
     FROM homework
     LEFT JOIN classes ON classes.id = homework.class_id AND classes.school_id = homework.school_id
     LEFT JOIN subjects ON subjects.id = homework.subject_id AND subjects.school_id = homework.school_id
     LEFT JOIN teachers ON teachers.id = homework.teacher_id AND teachers.school_id = homework.school_id
     WHERE ${where.join(' AND ')}
     ORDER BY homework.due_date ASC ${paginationSql}`,
    queryParams
  );
  if (!rows.length) return rows;

  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const [submissions] = await pool.execute(
    `SELECT homework_id, student_id, file_url, submitted_date, status,
            reason_for_missing, marks, feedback
     FROM homework_submissions
     WHERE homework_id IN (${placeholders})`,
    ids
  );
  const submissionsByHomework = new Map();
  for (const submission of submissions) {
    if (!submissionsByHomework.has(submission.homework_id)) {
      submissionsByHomework.set(submission.homework_id, []);
    }
    submissionsByHomework.get(submission.homework_id).push(mapSubmission(submission));
  }
  return rows.map((row) => ({
    ...mapHomework(row),
    submissions: submissionsByHomework.get(row.id) || [],
  }));
};

const createHomework = async ({ schoolId, teacherId, data }) => {
  const standard = String(data.classStandard || '').trim();
  const division = String(data.classDivision || '').trim();
  if (!standard || !division || !data.dueDate || !data.title) {
    const error = new Error('Class, title, and due date are required');
    error.statusCode = 400;
    throw error;
  }

  const pool = getMysqlPool();
  const [classRows] = await pool.execute(
    'SELECT id FROM classes WHERE school_id = ? AND standard = ? AND division = ? LIMIT 1',
    [schoolId, standard, division]
  );
  const classData = classRows.length
    ? { _id: classRows[0].id }
    : await createClass({ schoolId, standard, division });

  let subjectId = data.subjectId;
  if (data.subjectName) {
    const subjectName = String(data.subjectName).trim();
    const [subjectRows] = await pool.execute(
      'SELECT id FROM subjects WHERE school_id = ? AND LOWER(name) = LOWER(?) LIMIT 1',
      [schoolId, subjectName]
    );
    if (subjectRows.length) {
      subjectId = subjectRows[0].id;
    } else {
      const code = subjectName.toUpperCase().replace(/\s+/g, '_');
      const [codeRows] = await pool.execute(
        'SELECT id FROM subjects WHERE school_id = ? AND code = ? LIMIT 1',
        [schoolId, code]
      );
      if (codeRows.length) {
        subjectId = codeRows[0].id;
      } else {
        const subject = await createSubject({
          schoolId,
          data: { name: subjectName, code },
        });
        subjectId = subject._id;
      }
    }
  } else if (subjectId) {
    const [subjectRows] = await pool.execute(
      'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
      [subjectId, schoolId]
    );
    if (!subjectRows.length) {
      const error = new Error('Subject not found');
      error.statusCode = 404;
      throw error;
    }
  }
  if (!subjectId) {
    const error = new Error('Subject is required');
    error.statusCode = 400;
    throw error;
  }

  const [teacherRows] = await pool.execute(
    `SELECT id, is_class_teacher, class_teacher_of
     FROM teachers WHERE id = ? AND school_id = ? LIMIT 1`,
    [teacherId, schoolId]
  );
  if (!teacherRows.length) {
    const error = new Error('Teacher profile not found');
    error.statusCode = 404;
    throw error;
  }

  const teacher = teacherRows[0];
  const [assignmentRows] = await pool.execute(
    `SELECT id FROM teacher_subject_class_assignments
     WHERE teacher_id = ? AND subject_id = ? AND class_id = ? LIMIT 1`,
    [teacherId, subjectId, classData._id]
  );
  const isClassTeacher = Boolean(teacher.is_class_teacher)
    && teacher.class_teacher_of === classData._id;
  if (!assignmentRows.length && !isClassTeacher) {
    const error = new Error('Access denied. You are not assigned to teach this subject in this class.');
    error.statusCode = 403;
    throw error;
  }

  const [studentCountRows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM students WHERE school_id = ? AND class_id = ?',
    [schoolId, classData._id]
  );
  const id = createId();
  await pool.execute(
    `INSERT INTO homework
      (id, school_id, class_id, subject_id, teacher_id, title, description, due_date,
       total_students, submitted_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
    [
      id,
      schoolId,
      classData._id,
      subjectId,
      teacherId,
      data.title,
      data.description || null,
      data.dueDate,
      Number(studentCountRows[0].total),
    ]
  );

  const [homework] = await loadHomeworkRows({ schoolId, homeworkId: id });
  return homework;
};

const listHomework = async ({ schoolId, classId, subjectId, page = 1, limit = 10 }) => {
  const safePage = parsePositiveInteger(page, 1);
  const safeLimit = parsePositiveInteger(limit, 10);
  const homework = await loadHomeworkRows({ schoolId, classId, subjectId, page: safePage, limit: safeLimit });
  const conditions = ['school_id = ?'];
  const params = [schoolId];
  if (classId) {
    conditions.push('class_id = ?');
    params.push(classId);
  }
  if (subjectId) {
    conditions.push('subject_id = ?');
    params.push(subjectId);
  }
  const [countRows] = await getMysqlPool().execute(
    `SELECT COUNT(*) AS total FROM homework WHERE ${conditions.join(' AND ')}`,
    params
  );
  const total = Number(countRows[0].total);
  return { homework, pagination: { total, pages: Math.ceil(total / safeLimit) } };
};

const listStudentHomework = async ({ schoolId, studentId, page = 1, limit = 10 }) => {
  const pool = getMysqlPool();
  const [studentRows] = await pool.execute(
    'SELECT class_id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
    [studentId, schoolId]
  );
  if (!studentRows.length) return null;

  const classId = studentRows[0].class_id;
  const safePage = parsePositiveInteger(page, 1);
  const safeLimit = parsePositiveInteger(limit, 10);
  const homework = await loadHomeworkRows({
    schoolId,
    studentClassId: classId,
    page: safePage,
    limit: safeLimit,
  });
  const [countRows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM homework WHERE school_id = ? AND class_id = ?',
    [schoolId, classId]
  );
  return { homework, pagination: { total: Number(countRows[0].total) } };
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

const submitHomework = async ({ schoolId, studentId, homeworkId, fileUrl, reasonForMissing }) => {
  const updated = await withTransaction(async (connection) => {
    const [homeworkRows] = await connection.execute(
      'SELECT id, due_date FROM homework WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [homeworkId, schoolId]
    );
    if (!homeworkRows.length) return null;

    const [studentRows] = await connection.execute(
      'SELECT id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
      [studentId, schoolId]
    );
    if (!studentRows.length) {
      const error = new Error('Student not found');
      error.statusCode = 404;
      throw error;
    }

    const [submissionRows] = await connection.execute(
      'SELECT id FROM homework_submissions WHERE homework_id = ? AND student_id = ? LIMIT 1 FOR UPDATE',
      [homeworkId, studentId]
    );
    if (submissionRows.length) {
      if (reasonForMissing) {
        await connection.execute(
          `UPDATE homework_submissions
           SET reason_for_missing = ?, status = 'Not Submitted'
           WHERE id = ?`,
          [reasonForMissing, submissionRows[0].id]
        );
      } else {
        const status = new Date() <= new Date(homeworkRows[0].due_date) ? 'Submitted' : 'Late';
        await connection.execute(
          `UPDATE homework_submissions
           SET file_url = ?, submitted_date = CURRENT_TIMESTAMP(3), status = ?
           WHERE id = ?`,
          [fileUrl || null, status, submissionRows[0].id]
        );
      }
    } else {
      const status = reasonForMissing
        ? 'Not Submitted'
        : (new Date() <= new Date(homeworkRows[0].due_date) ? 'Submitted' : 'Late');
      await connection.execute(
        `INSERT INTO homework_submissions
          (homework_id, student_id, file_url, submitted_date, status, reason_for_missing)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          homeworkId,
          studentId,
          reasonForMissing ? null : (fileUrl || null),
          reasonForMissing ? null : new Date(),
          status,
          reasonForMissing || '',
        ]
      );
      if (!reasonForMissing) {
        await connection.execute(
          'UPDATE homework SET submitted_count = submitted_count + 1 WHERE id = ? AND school_id = ?',
          [homeworkId, schoolId]
        );
      }
    }
    return true;
  });
  if (!updated) return null;
  return (await loadHomeworkRows({ schoolId, homeworkId }))[0];
};

const gradeHomework = async ({ schoolId, homeworkId, studentId, marks, feedback }) =>
  withTransaction(async (connection) => {
    const [homeworkRows] = await connection.execute(
      'SELECT id FROM homework WHERE id = ? AND school_id = ? LIMIT 1',
      [homeworkId, schoolId]
    );
    if (!homeworkRows.length) return { notFound: 'homework' };
    const [submissionRows] = await connection.execute(
      `SELECT * FROM homework_submissions
       WHERE homework_id = ? AND student_id = ? LIMIT 1`,
      [homeworkId, studentId]
    );
    if (!submissionRows.length) return { notFound: 'submission' };
    await connection.execute(
      `UPDATE homework_submissions SET marks = ?, feedback = ?
       WHERE homework_id = ? AND student_id = ?`,
      [marks, feedback || null, homeworkId, studentId]
    );
    return {
      studentId: submissionRows[0].student_id,
      fileUrl: submissionRows[0].file_url,
      submittedDate: submissionRows[0].submitted_date,
      status: submissionRows[0].status,
      reasonForMissing: submissionRows[0].reason_for_missing,
      marks: marks === undefined ? submissionRows[0].marks : marks,
      feedback: feedback === undefined ? submissionRows[0].feedback : feedback,
    };
  });

const updateHomework = async ({ schoolId, homeworkId, data }) => {
  const fieldColumns = {
    classId: 'class_id',
    subjectId: 'subject_id',
    teacherId: 'teacher_id',
    title: 'title',
    description: 'description',
    fileUrl: 'file_url',
    dueDate: 'due_date',
    totalStudents: 'total_students',
    submittedCount: 'submitted_count',
  };
  const updates = Object.entries(data)
    .filter(([field]) => Object.prototype.hasOwnProperty.call(fieldColumns, field))
    .map(([field, value]) => [fieldColumns[field], value]);
  if (updates.length) {
    const assignments = updates.map(([column]) => `${column} = ?`).join(', ');
    await getMysqlPool().execute(
      `UPDATE homework SET ${assignments}, updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [...updates.map(([, value]) => value), homeworkId, schoolId]
    );
  }
  const homework = await loadHomeworkRows({ schoolId, homeworkId });
  return homework[0] || null;
};

const deleteHomework = async ({ schoolId, homeworkId }) =>
  withTransaction(async (connection) => {
    const [rows] = await connection.execute(
      'SELECT id FROM homework WHERE id = ? AND school_id = ? LIMIT 1',
      [homeworkId, schoolId]
    );
    if (!rows.length) return false;
    await connection.execute('DELETE FROM homework_submissions WHERE homework_id = ?', [homeworkId]);
    await connection.execute('DELETE FROM homework WHERE id = ? AND school_id = ?', [homeworkId, schoolId]);
    return true;
  });

module.exports = {
  createHomework,
  deleteHomework,
  gradeHomework,
  listHomework,
  listStudentHomework,
  submitHomework,
  updateHomework,
};
