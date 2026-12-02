const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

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

const mapExam = (row) => ({
  _id: row.id,
  schoolId: row.school_id,
  name: row.name,
  classId: row.class_id,
  subjectId: row.subject_id,
  date: row.date,
  startTime: row.start_time,
  endTime: row.end_time,
  totalMarks: Number(row.total_marks),
  passingMarks: Number(row.passing_marks),
  duration: row.duration,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapMark = (row, populate = {}) => ({
  _id: row.id,
  schoolId: row.school_id,
  examId: populate.exam
    ? { _id: row.exam_id, name: row.exam_name, date: row.exam_date }
    : row.exam_id,
  studentId: populate.student
    ? {
      _id: row.student_id,
      name: row.student_name,
      email: row.student_email,
      rollNumber: row.roll_number,
      ...(row.class_id === undefined ? {} : { classId: row.class_id }),
    }
    : row.student_id,
  subjectId: populate.subject
    ? { _id: row.subject_id, name: row.subject_name, code: row.subject_code }
    : row.subject_id,
  marks: Number(row.marks),
  outOfMarks: Number(row.out_of_marks),
  percentage: row.percentage === null ? null : Number(row.percentage),
  grade: row.grade,
  passStatus: row.pass_status,
  remarks: row.remarks,
  enteredBy: row.entered_by,
  enteredByModel: row.entered_by_model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const findExam = async (executor, schoolId, examId, lock = false) => {
  const [rows] = await executor.execute(
    `SELECT * FROM exams WHERE id = ? AND school_id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [examId, schoolId]
  );
  return rows[0] || null;
};

const validateExamReferences = async (executor, { schoolId, classId, subjectId }) => {
  const [classes] = await executor.execute(
    'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
    [classId, schoolId]
  );
  if (classes.length === 0) throw httpError(404, 'Class not found');
  if (subjectId) {
    const [subjects] = await executor.execute(
      'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
      [subjectId, schoolId]
    );
    if (subjects.length === 0) throw httpError(404, 'Subject not found');
  }
};

const assertTeacherAssignment = async (executor, {
  schoolId,
  teacherId,
  classId,
  subjectId,
  allowClassTeacher = false,
}) => {
  const [teachers] = await executor.execute(
    `SELECT id, is_class_teacher, class_teacher_of
     FROM teachers WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1`,
    [teacherId, schoolId]
  );
  if (teachers.length === 0) throw httpError(404, 'Teacher profile not found');
  const teacher = teachers[0];
  if (allowClassTeacher && teacher.is_class_teacher && teacher.class_teacher_of === classId) {
    return;
  }

  if (subjectId) {
    const [assignments] = await executor.execute(
      `SELECT id FROM teacher_subject_class_assignments
       WHERE teacher_id = ? AND subject_id = ? AND class_id = ? LIMIT 1`,
      [teacherId, subjectId, classId]
    );
    if (assignments.length > 0) return;
  }
  throw httpError(403, 'Access denied. You are not assigned to teach this subject in this class.');
};

const createExam = async ({ schoolId, data }) => {
  const id = createId();
  await validateExamReferences(getMysqlPool(), {
    schoolId,
    classId: data.classId,
    subjectId: data.subjectId,
  });
  await getMysqlPool().execute(
    `INSERT INTO exams
       (id, school_id, name, class_id, subject_id, date, total_marks, passing_marks,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
    [
      id,
      schoolId,
      data.name,
      data.classId,
      data.subjectId || null,
      data.date,
      data.totalMarks === undefined ? 100 : data.totalMarks,
      data.passingMarks === undefined ? 35 : data.passingMarks,
    ]
  );
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM exams WHERE id = ? AND school_id = ? LIMIT 1',
    [id, schoolId]
  );
  return mapExam(rows[0]);
};

const updateExam = async ({ schoolId, examId, updates, userId, role }) =>
  withTransaction(async (connection) => {
    const exam = await findExam(connection, schoolId, examId, true);
    if (!exam) throw httpError(404, 'Exam not found');
    const targetClassId = updates.classId === undefined ? exam.class_id : updates.classId;
    const targetSubjectId = updates.subjectId === undefined ? exam.subject_id : updates.subjectId;
    if (role === 'teacher') {
      await assertTeacherAssignment(connection, {
        schoolId,
        teacherId: userId,
        classId: targetClassId,
        subjectId: targetSubjectId,
      });
    }

    await validateExamReferences(connection, {
      schoolId,
      classId: targetClassId,
      subjectId: targetSubjectId,
    });

    const columns = {
      name: 'name',
      classId: 'class_id',
      subjectId: 'subject_id',
      date: 'date',
      startTime: 'start_time',
      endTime: 'end_time',
      totalMarks: 'total_marks',
      passingMarks: 'passing_marks',
      duration: 'duration',
    };
    const assignments = [];
    const values = [];
    for (const [field, column] of Object.entries(columns)) {
      if (updates[field] === undefined) continue;
      assignments.push(`${column} = ?`);
      values.push(field === 'subjectId' ? updates[field] || null : updates[field]);
    }
    if (assignments.length > 0) {
      assignments.push('updated_at = CURRENT_TIMESTAMP(3)');
      await connection.execute(
        `UPDATE exams SET ${assignments.join(', ')} WHERE id = ? AND school_id = ?`,
        [...values, examId, schoolId]
      );
    }
    const [rows] = await connection.execute(
      'SELECT * FROM exams WHERE id = ? AND school_id = ? LIMIT 1',
      [examId, schoolId]
    );
    return mapExam(rows[0]);
  });

const deleteExam = async ({ schoolId, examId, userId, role }) => withTransaction(async (connection) => {
  const exam = await findExam(connection, schoolId, examId, true);
  if (!exam) throw httpError(404, 'Exam not found');
  if (role === 'teacher') {
    await assertTeacherAssignment(connection, {
      schoolId,
      teacherId: userId,
      classId: exam.class_id,
      subjectId: exam.subject_id,
    });
  }

  await connection.execute('DELETE FROM marks WHERE exam_id = ? AND school_id = ?', [examId, schoolId]);
  const [notices] = await connection.execute(
    'SELECT id FROM notices WHERE exam_id = ? AND school_id = ?',
    [examId, schoolId]
  );
  for (const notice of notices) {
    await connection.execute('DELETE FROM notice_views WHERE notice_id = ?', [notice.id]);
    await connection.execute('DELETE FROM notice_attachments WHERE notice_id = ?', [notice.id]);
  }
  await connection.execute('DELETE FROM notices WHERE exam_id = ? AND school_id = ?', [examId, schoolId]);
  await connection.execute('DELETE FROM exams WHERE id = ? AND school_id = ?', [examId, schoolId]);
});

const validateMarkReferences = async (executor, { schoolId, examId, studentId, subjectId }) => {
  const exam = await findExam(executor, schoolId, examId);
  if (!exam) throw httpError(404, 'Exam not found');
  if (exam.subject_id && exam.subject_id !== subjectId) {
    throw httpError(400, 'Subject does not match the exam');
  }
  const [students] = await executor.execute(
    'SELECT id FROM students WHERE id = ? AND school_id = ? LIMIT 1',
    [studentId, schoolId]
  );
  if (students.length === 0) throw httpError(404, 'Student not found');
  const [subjects] = await executor.execute(
    'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
    [subjectId, schoolId]
  );
  if (subjects.length === 0) throw httpError(404, 'Subject not found');
  return exam;
};

const saveMark = async ({
  schoolId,
  userId,
  role,
  examId,
  studentId,
  subjectId,
  marks,
  outOfMarks,
  passStatus,
  remarks,
}) => withTransaction(async (connection) => {
  const exam = await validateMarkReferences(connection, {
    schoolId,
    examId,
    studentId,
    subjectId,
  });
  if (role === 'teacher') {
    await assertTeacherAssignment(connection, {
      schoolId,
      teacherId: userId,
      classId: exam.class_id,
      subjectId,
    });
  }
  if (!Number.isFinite(Number(marks)) || Number(marks) < 0 ||
      !Number.isFinite(Number(outOfMarks)) || Number(outOfMarks) <= 0) {
    throw httpError(400, 'Marks must be non-negative and out of marks must be positive');
  }
  if (passStatus && !['Pass', 'Fail'].includes(passStatus)) {
    throw httpError(400, 'Pass status must be Pass or Fail');
  }

  const percentage = ((Number(marks) / Number(outOfMarks)) * 100).toFixed(2);
  const [existing] = await connection.execute(
    `SELECT id FROM marks
     WHERE school_id = ? AND exam_id = ? AND student_id = ? AND subject_id = ?
     LIMIT 1 FOR UPDATE`,
    [schoolId, examId, studentId, subjectId]
  );
  const isNew = existing.length === 0;
  const id = isNew ? createId() : existing[0].id;
  if (isNew) {
    await connection.execute(
      `INSERT INTO marks
         (id, school_id, exam_id, student_id, subject_id, marks, out_of_marks,
          percentage, pass_status, remarks, entered_by, entered_by_model,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        id,
        schoolId,
        examId,
        studentId,
        subjectId,
        marks,
        outOfMarks,
        percentage,
        passStatus || null,
        remarks || null,
        userId,
        role === 'teacher' ? 'Teacher' : 'User',
      ]
    );
  } else {
    await connection.execute(
      `UPDATE marks
       SET marks = ?, out_of_marks = ?, percentage = ?, pass_status = ?, remarks = ?,
           updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [marks, outOfMarks, percentage, passStatus || null, remarks || null, id, schoolId]
    );
  }

  const [rows] = await connection.execute(
    'SELECT * FROM marks WHERE id = ? AND school_id = ? LIMIT 1',
    [id, schoolId]
  );
  return { mark: mapMark(rows[0]), isNew };
});

const enterMark = async (data) => saveMark(data);

const bulkEnterMarks = async ({ schoolId, userId, role, examId, subjectId, marksData }) => {
  const exam = await findExam(getMysqlPool(), schoolId, examId);
  if (!exam) throw httpError(404, 'Exam not found');
  if (role === 'teacher') {
    await assertTeacherAssignment(getMysqlPool(), {
      schoolId,
      teacherId: userId,
      classId: exam.class_id,
      subjectId,
    });
  }

  const results = [];
  const errors = [];
  for (const [index, item] of marksData.entries()) {
    try {
      const { mark } = await saveMark({
        schoolId,
        userId,
        role,
        examId,
        subjectId,
        ...item,
      });
      results.push(mark);
    } catch (error) {
      errors.push({ index, error: error.message });
    }
  }
  return { entered: results.length, errors };
};

const listStudentMarks = async ({ schoolId, studentId }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT m.*, e.name AS exam_name, e.date AS exam_date,
            s.name AS subject_name, s.code AS subject_code
     FROM marks m
     LEFT JOIN exams e ON e.id = m.exam_id
     LEFT JOIN subjects s ON s.id = m.subject_id
     WHERE m.school_id = ? AND m.student_id = ?
     ORDER BY m.created_at DESC`,
    [schoolId, studentId]
  );
  return rows.map((row) => mapMark(row, { exam: true, subject: true }));
};

const getExamResult = async ({ schoolId, examId, userId, role }) => {
  const exam = await findExam(getMysqlPool(), schoolId, examId);
  if (!exam) throw httpError(404, 'Exam not found');
  if (role === 'teacher') {
    await assertTeacherAssignment(getMysqlPool(), {
      schoolId,
      teacherId: userId,
      classId: exam.class_id,
      subjectId: exam.subject_id,
      allowClassTeacher: true,
    });
  }

  const [rows] = await getMysqlPool().execute(
    `SELECT m.*, s.name AS student_name, s.email AS student_email,
            s.roll_number, sub.name AS subject_name
     FROM marks m
     LEFT JOIN students s ON s.id = m.student_id
     LEFT JOIN subjects sub ON sub.id = m.subject_id
     WHERE m.school_id = ? AND m.exam_id = ?
     ORDER BY m.marks DESC`,
    [schoolId, examId]
  );
  const results = rows.map((row) => mapMark(row, { student: true, subject: true }));
  const totalStudents = results.length;
  const topScore = totalStudents > 0 ? Math.max(...results.map((result) => result.marks)) : 0;
  const averageScore = totalStudents > 0
    ? (results.reduce((sum, result) => sum + result.marks, 0) / totalStudents).toFixed(2)
    : 0;
  const passedCount = results.filter((result) => result.marks >= result.outOfMarks * 0.35).length;
  return {
    results,
    summary: {
      totalStudents,
      topScore,
      averageScore,
      passedCount,
      failedCount: totalStudents - passedCount,
    },
  };
};

const listToppers = async ({ schoolId, examId, classId, limit: limitValue }) => {
  const parsedLimit = Number.parseInt(limitValue, 10);
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 1000) : 10;
  const conditions = ['m.school_id = ?'];
  const params = [schoolId];
  if (examId) {
    conditions.push('m.exam_id = ?');
    params.push(examId);
  }
  if (classId) {
    conditions.push('s.class_id = ?');
    params.push(classId);
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT m.*, s.name AS student_name, s.email AS student_email,
            s.roll_number, s.class_id
     FROM marks m
     INNER JOIN students s ON s.id = m.student_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY m.percentage DESC LIMIT ?`,
    [...params, limit]
  );
  return rows.map((row) => mapMark(row, { student: true }));
};

module.exports = {
  bulkEnterMarks,
  createExam,
  deleteExam,
  enterMark,
  getExamResult,
  listStudentMarks,
  listToppers,
  updateExam,
};
