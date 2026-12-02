const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const createId = () => crypto.randomBytes(12).toString('hex');
const placeholders = (values) => values.map(() => '?').join(', ');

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

const mapQuestion = (row, options = []) => ({
  _id: row.id,
  ...(row.position === undefined ? {} : { index: Number(row.position) }),
  prompt: row.prompt,
  options,
  correctOption: Number(row.correct_option),
  explanation: row.explanation,
  points: Number(row.points),
  ...(row.created_by === undefined ? {} : {
    createdBy: row.created_by,
    createdByModel: row.created_by_model,
  }),
  ...(row.created_at === undefined ? {} : { createdAt: row.created_at }),
  ...(row.updated_at === undefined ? {} : { updatedAt: row.updated_at }),
});

const mapResource = (row) => ({
  _id: row.id,
  title: row.title,
  url: row.url,
  type: row.type,
});

const loadExam = async (executor, { schoolId, examId }) => {
  const [examRows] = await executor.execute(
    'SELECT * FROM national_exams WHERE id = ? AND school_id = ? LIMIT 1',
    [examId, schoolId]
  );
  if (!examRows.length) return null;
  const [questionRows] = await executor.execute(
    `SELECT id, position, prompt, correct_option, explanation, points
     FROM national_exam_questions WHERE exam_id = ? ORDER BY position`,
    [examId]
  );
  const questionIds = questionRows.map((row) => row.id);
  let optionRows = [];
  if (questionIds.length) {
    [optionRows] = await executor.execute(
      `SELECT question_id, option_index, option_text
       FROM national_exam_question_options
       WHERE question_id IN (${placeholders(questionIds)})
       ORDER BY option_index`,
      questionIds
    );
  }
  const optionsByQuestion = new Map();
  for (const row of optionRows) {
    const options = optionsByQuestion.get(row.question_id) || [];
    options[Number(row.option_index)] = row.option_text;
    optionsByQuestion.set(row.question_id, options);
  }
  const [resourceRows] = await executor.execute(
    'SELECT * FROM national_exam_resources WHERE exam_id = ? ORDER BY position',
    [examId]
  );
  const exam = examRows[0];
  return {
    _id: exam.id,
    schoolId: exam.school_id,
    title: exam.title,
    description: exam.description,
    grade: exam.grade,
    subject: exam.subject,
    durationMinutes: Number(exam.duration_minutes),
    attemptsAllowed: Number(exam.attempts_allowed),
    availableFrom: exam.available_from,
    availableUntil: exam.available_until,
    status: exam.status,
    createdBy: exam.created_by,
    createdByModel: exam.created_by_model,
    createdAt: exam.created_at,
    updatedAt: exam.updated_at,
    questions: questionRows.map((row) =>
      mapQuestion(row, optionsByQuestion.get(row.id) || [])),
    resources: resourceRows.map(mapResource),
  };
};

const insertExamChildren = async (connection, examId, questions, resources) => {
  for (const [position, question] of questions.entries()) {
    const questionId = createId();
    await connection.execute(
      `INSERT INTO national_exam_questions
        (id, exam_id, position, prompt, correct_option, explanation, points)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        questionId,
        examId,
        position,
        question.prompt,
        Number(question.correctOption),
        question.explanation || '',
        Math.max(1, Number(question.points) || 1),
      ]
    );
    for (const [optionIndex, option] of question.options.entries()) {
      await connection.execute(
        `INSERT INTO national_exam_question_options (question_id, option_index, option_text)
         VALUES (?, ?, ?)`,
        [questionId, optionIndex, String(option)]
      );
    }
  }
  for (const [position, resource] of resources.entries()) {
    await connection.execute(
      `INSERT INTO national_exam_resources (id, exam_id, position, title, url, type)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        createId(),
        examId,
        position,
        resource.title || '',
        resource.url || '',
        resource.type || 'other',
      ]
    );
  }
};

const mapAttempt = (row, answers = []) => ({
  _id: row.id,
  schoolId: row.school_id,
  examId: row.exam_id,
  studentId: row.student_id,
  status: row.status,
  startedAt: row.started_at,
  expiresAt: row.expires_at,
  submittedAt: row.submitted_at,
  score: row.score === null ? null : Number(row.score),
  maxScore: row.max_score === null ? null : Number(row.max_score),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  answers,
});

const loadAttempt = async (executor, { schoolId, studentId, attemptId, status, forUpdate = false }) => {
  const conditions = ['id = ?', 'school_id = ?', 'student_id = ?'];
  const params = [attemptId, schoolId, studentId];
  if (status) {
    conditions.push('status = ?');
    params.push(status);
  }
  const [attemptRows] = await executor.execute(
    `SELECT * FROM national_exam_attempts WHERE ${conditions.join(' AND ')} LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    params
  );
  if (!attemptRows.length) return null;
  const [answerRows] = await executor.execute(
    `SELECT question_index, selected_option, flagged
     FROM national_exam_attempt_answers WHERE attempt_id = ? ORDER BY question_index`,
    [attemptId]
  );
  return mapAttempt(attemptRows[0], answerRows.map((row) => ({
    questionIndex: Number(row.question_index),
    selectedOption: row.selected_option === null ? null : Number(row.selected_option),
    flagged: Boolean(row.flagged),
  })));
};

const canTeachGrade = async ({ schoolId, teacherId, grade }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT teachers.id
     FROM teachers
     LEFT JOIN teacher_assigned_standards
       ON teacher_assigned_standards.teacher_id = teachers.id
       AND teacher_assigned_standards.standard = ?
     WHERE teachers.id = ? AND teachers.school_id = ?
       AND (
         teacher_assigned_standards.id IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM classes
           WHERE classes.school_id = teachers.school_id AND classes.standard = ?
             AND (
               classes.class_teacher_id = teachers.id
               OR classes.id = teachers.class_teacher_of
               OR EXISTS (
                 SELECT 1 FROM teacher_classes
                 WHERE teacher_classes.teacher_id = teachers.id
                   AND teacher_classes.class_id = classes.id
               )
               OR EXISTS (
                 SELECT 1 FROM teacher_subject_class_assignments
                 WHERE teacher_subject_class_assignments.teacher_id = teachers.id
                   AND teacher_subject_class_assignments.class_id = classes.id
               )
             )
         )
       )
     LIMIT 1`,
    [String(grade), teacherId, schoolId, String(grade)]
  );
  return rows.length > 0;
};

const getStudentGrade = async ({ schoolId, studentId }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT classes.standard FROM students
     LEFT JOIN classes ON classes.id = students.class_id AND classes.school_id = students.school_id
     WHERE students.id = ? AND students.school_id = ? LIMIT 1`,
    [studentId, schoolId]
  );
  return rows.length ? rows[0].standard : undefined;
};

const listExams = async ({ schoolId, role, studentId, grade }) => {
  const pool = getMysqlPool();
  let studentGrade = grade;
  if (role === 'student') {
    studentGrade = await getStudentGrade({ schoolId, studentId });
    if (studentGrade === undefined) return { studentNotFound: true };
  }
  const conditions = ['school_id = ?'];
  const params = [schoolId];
  if (role === 'student') {
    conditions.push('status = ?');
    params.push('published');
    conditions.push('grade = ?');
    params.push(String(studentGrade || ''));
  } else if (grade) {
    conditions.push('grade = ?');
    params.push(String(grade));
  }
  const [rows] = await pool.execute(
    `SELECT national_exams.*,
            (SELECT COUNT(*) FROM national_exam_questions q WHERE q.exam_id = national_exams.id) AS question_count
     FROM national_exams WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC`,
    params
  );
  if (role !== 'student') {
    return {
      exams: rows.map((row) => ({
        ...mapExamSummary(row),
        questionCount: Number(row.question_count),
      })),
    };
  }
  if (!rows.length) return { exams: [] };
  const examIds = rows.map((row) => row.id);
  const [attemptRows] = await pool.execute(
    `SELECT * FROM national_exam_attempts
     WHERE school_id = ? AND student_id = ? AND exam_id IN (${placeholders(examIds)})
     ORDER BY created_at DESC`,
    [schoolId, studentId, ...examIds]
  );
  const latestAttempts = new Map();
  const attemptCounts = new Map();
  for (const row of attemptRows) {
    const count = attemptCounts.get(row.exam_id) || 0;
    if (row.status === 'submitted') attemptCounts.set(row.exam_id, count + 1);
    if (!latestAttempts.has(row.exam_id)) latestAttempts.set(row.exam_id, row);
  }
  return {
    exams: rows.map((row) => {
      const latest = latestAttempts.get(row.id);
      return {
        ...mapExamSummary(row),
        questionCount: Number(row.question_count),
        attemptCount: attemptCounts.get(row.id) || 0,
        latestAttempt: latest ? {
          _id: latest.id,
          status: latest.status,
          score: latest.score === null ? null : Number(latest.score),
          maxScore: latest.max_score === null ? null : Number(latest.max_score),
          startedAt: latest.started_at,
          submittedAt: latest.submitted_at,
        } : null,
      };
    }),
  };
};

const mapExamSummary = (row) => ({
  _id: row.id,
  schoolId: row.school_id,
  title: row.title,
  description: row.description,
  grade: row.grade,
  subject: row.subject,
  durationMinutes: Number(row.duration_minutes),
  attemptsAllowed: Number(row.attempts_allowed),
  availableFrom: row.available_from,
  availableUntil: row.available_until,
  status: row.status,
  createdBy: row.created_by,
  createdByModel: row.created_by_model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const getExamById = ({ schoolId, examId }) =>
  loadExam(getMysqlPool(), { schoolId, examId });

const createExam = async ({ schoolId, userId, role, data }) => {
  const id = createId();
  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO national_exams
        (id, school_id, title, description, grade, subject, duration_minutes,
         attempts_allowed, available_from, available_until, status, created_by,
         created_by_model, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        id,
        schoolId,
        data.title,
        data.description || '',
        String(data.grade),
        data.subject,
        Number(data.durationMinutes),
        Math.max(0, Number(data.attemptsAllowed) || 0),
        data.availableFrom || null,
        data.availableUntil || null,
        data.status === 'published' ? 'published' : 'draft',
        userId,
        role === 'admin' ? 'User' : 'Teacher',
      ]
    );
    await insertExamChildren(connection, id, data.questions, data.resources || []);
  });
  return loadExam(getMysqlPool(), { schoolId, examId: id });
};

const verifyManager = (req, exam) => {
  if (!exam || String(exam.schoolId) !== String(req.user.schoolId)) return false;
  return req.user.role === 'admin' || (
    exam.createdByModel === 'Teacher' && String(exam.createdBy) === String(req.user.userId)
  );
};

const getExamForStudent = async ({ schoolId, studentId, examId }) => {
  const studentGrade = await getStudentGrade({ schoolId, studentId });
  if (studentGrade === undefined) return { error: { status: 404, message: 'Student not found' } };
  const exam = await loadExam(getMysqlPool(), { schoolId, examId });
  if (!exam || exam.status !== 'published') {
    return { error: { status: 404, message: 'Practice exam not found' } };
  }
  if (String(studentGrade || '') !== String(exam.grade)) {
    return { error: { status: 403, message: 'This practice exam is not assigned to your grade' } };
  }
  return { student: { _id: studentId, classId: { standard: studentGrade } }, exam };
};

const updateStatus = async ({ schoolId, examId, status }) => {
  await getMysqlPool().execute(
    `UPDATE national_exams SET status = ?, updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ? AND school_id = ?`,
    [status, examId, schoolId]
  );
  return loadExam(getMysqlPool(), { schoolId, examId });
};

const deleteExam = async ({ schoolId, examId }) => withTransaction(async (connection) => {
  const [rows] = await connection.execute(
    'SELECT id FROM national_exams WHERE id = ? AND school_id = ? LIMIT 1',
    [examId, schoolId]
  );
  if (!rows.length) return false;
  const [attemptRows] = await connection.execute(
    'SELECT id FROM national_exam_attempts WHERE school_id = ? AND exam_id = ?',
    [schoolId, examId]
  );
  if (attemptRows.length) {
    const attemptIds = attemptRows.map((row) => row.id);
    await connection.execute(
      `DELETE FROM national_exam_attempt_answers WHERE attempt_id IN (${placeholders(attemptIds)})`,
      attemptIds
    );
  }
  await connection.execute(
    'DELETE FROM national_exam_attempts WHERE school_id = ? AND exam_id = ?',
    [schoolId, examId]
  );
  const [questionRows] = await connection.execute(
    'SELECT id FROM national_exam_questions WHERE exam_id = ?',
    [examId]
  );
  if (questionRows.length) {
    const questionIds = questionRows.map((row) => row.id);
    await connection.execute(
      `DELETE FROM national_exam_question_options WHERE question_id IN (${placeholders(questionIds)})`,
      questionIds
    );
  }
  await connection.execute('DELETE FROM national_exam_questions WHERE exam_id = ?', [examId]);
  await connection.execute('DELETE FROM national_exam_resources WHERE exam_id = ?', [examId]);
  await connection.execute('DELETE FROM national_exams WHERE id = ? AND school_id = ?', [examId, schoolId]);
  return true;
});

const startAttempt = async ({ schoolId, studentId, examId, durationMinutes, attemptsAllowed }) =>
  withTransaction(async (connection) => {
    const [examRows] = await connection.execute(
      `SELECT id FROM national_exams
       WHERE id = ? AND school_id = ? AND status = 'published'
       LIMIT 1 FOR UPDATE`,
      [examId, schoolId]
    );
    if (!examRows.length) return { error: { status: 404, message: 'Practice exam not found' } };
    if (attemptsAllowed > 0) {
      const [countRows] = await connection.execute(
        `SELECT COUNT(*) AS total FROM national_exam_attempts
         WHERE school_id = ? AND exam_id = ? AND student_id = ? AND status = 'submitted'`,
        [schoolId, examId, studentId]
      );
      if (Number(countRows[0].total) >= attemptsAllowed) {
        return { error: { status: 403, message: 'You have used all allowed attempts' } };
      }
    }
    const now = new Date();
    const attemptId = createId();
    const expiresAt = new Date(now.getTime() + durationMinutes * 60 * 1000);
    await connection.execute(
      `INSERT INTO national_exam_attempts
        (id, school_id, exam_id, student_id, status, started_at, expires_at,
         score, max_score, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'in-progress', ?, ?, NULL, NULL, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [attemptId, schoolId, examId, studentId, now, expiresAt]
    );
    return {
      _id: attemptId,
      schoolId,
      examId,
      studentId,
      status: 'in-progress',
      startedAt: now,
      expiresAt,
      submittedAt: null,
      score: null,
      maxScore: null,
      answers: [],
    };
  });

const getAttempt = async ({ schoolId, studentId, attemptId }) => {
  const attempt = await loadAttempt(getMysqlPool(), { schoolId, studentId, attemptId });
  if (!attempt) return null;
  const exam = await loadExam(getMysqlPool(), { schoolId, examId: attempt.examId });
  if (!exam) return { attempt, exam: null };
  return { attempt, exam };
};

const saveAnswers = async ({ schoolId, studentId, attemptId, answers }) =>
  withTransaction(async (connection) => {
    const attempt = await loadAttempt(connection, {
      schoolId,
      studentId,
      attemptId,
      status: 'in-progress',
      forUpdate: true,
    });
    if (!attempt) return { error: { status: 404, message: 'Active exam attempt not found' } };
    if (new Date() >= new Date(attempt.expiresAt)) {
      return { error: { status: 410, message: 'Time is up. Submit your answers now.' } };
    }
    const exam = await loadExam(connection, { schoolId, examId: attempt.examId });
    if (!exam) return { error: { status: 404, message: 'Practice exam not found' } };
    await connection.execute(
      'DELETE FROM national_exam_attempt_answers WHERE attempt_id = ?',
      [attemptId]
    );
    for (const answer of answers) {
      await connection.execute(
        `INSERT INTO national_exam_attempt_answers
          (attempt_id, question_index, selected_option, flagged)
         VALUES (?, ?, ?, ?)`,
        [attemptId, answer.questionIndex, answer.selectedOption, answer.flagged ? 1 : 0]
      );
    }
    return { savedAt: new Date(), answers };
  });

const submitAttempt = async ({
  schoolId,
  studentId,
  attemptId,
  answers,
}) => withTransaction(async (connection) => {
  const attempt = await loadAttempt(connection, {
    schoolId,
    studentId,
    attemptId,
    status: 'in-progress',
    forUpdate: true,
  });
  if (!attempt) return { error: { status: 404, message: 'Active exam attempt not found' } };
  const exam = await loadExam(connection, { schoolId, examId: attempt.examId });
  if (!exam) return { error: { status: 404, message: 'Practice exam not found' } };
  const finalAnswers = answers === undefined ? attempt.answers : answers;
  const answerMap = new Map(finalAnswers.map((answer) => [
    answer.questionIndex,
    answer.selectedOption,
  ]));
  let score = 0;
  let maxScore = 0;
  const review = exam.questions.map((question, questionIndex) => {
    maxScore += question.points;
    const selectedOption = answerMap.get(questionIndex) ?? null;
    const isCorrect = selectedOption === question.correctOption;
    if (isCorrect) score += question.points;
    return {
      questionIndex,
      selectedOption,
      correctOption: question.correctOption,
      isCorrect,
      explanation: question.explanation,
    };
  });
  await connection.execute(
    'DELETE FROM national_exam_attempt_answers WHERE attempt_id = ?',
    [attemptId]
  );
  for (const answer of finalAnswers) {
    await connection.execute(
      `INSERT INTO national_exam_attempt_answers
        (attempt_id, question_index, selected_option, flagged)
       VALUES (?, ?, ?, ?)`,
      [attemptId, answer.questionIndex, answer.selectedOption, answer.flagged ? 1 : 0]
    );
  }
  const submittedAt = new Date();
  await connection.execute(
    `UPDATE national_exam_attempts
     SET status = 'submitted', submitted_at = ?, score = ?, max_score = ?,
         updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ? AND school_id = ? AND student_id = ? AND status = 'in-progress'`,
    [submittedAt, score, maxScore, attemptId, schoolId, studentId]
  );
  return {
    attempt: {
      _id: attemptId,
      status: 'submitted',
      score,
      maxScore,
      submittedAt,
    },
    exam,
    answers: finalAnswers,
    review: { score, maxScore, review },
  };
});

const listQuestionBank = async ({ schoolId, grade, subject, search, user }) => {
  const conditions = ['school_id = ?'];
  const params = [schoolId];
  if (['6', '8', '12'].includes(String(grade))) {
    conditions.push('grade = ?');
    params.push(String(grade));
  }
  if (subject) {
    conditions.push('subject = ?');
    params.push(subject);
  }
  if (search) {
    conditions.push('(prompt LIKE ? OR topic LIKE ? OR subject LIKE ?)');
    const searchTerm = `%${search}%`;
    params.push(searchTerm, searchTerm, searchTerm);
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT * FROM national_questions WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC`,
    params
  );
  if (!rows.length) return { questions: [] };
  const ids = rows.map((row) => row.id);
  const [optionRows] = await getMysqlPool().execute(
    `SELECT question_id, option_index, option_text FROM national_question_options
     WHERE question_id IN (${placeholders(ids)}) ORDER BY option_index`,
    ids
  );
  const optionsById = new Map();
  for (const row of optionRows) {
    const options = optionsById.get(row.question_id) || [];
    options[Number(row.option_index)] = row.option_text;
    optionsById.set(row.question_id, options);
  }
  return {
    questions: rows.map((row) => {
      const question = mapQuestion({
        ...row,
        created_by: row.created_by,
        created_by_model: row.created_by_model,
      }, optionsById.get(row.id) || []);
      return {
        ...question,
        grade: row.grade,
        subject: row.subject,
        topic: row.topic,
        difficulty: row.difficulty,
        canManage: user.role === 'admin' || (
          row.created_by_model === 'Teacher'
          && String(row.created_by) === String(user.userId)
        ),
      };
    }),
  };
};

const createBankQuestion = async ({ schoolId, userId, role, data }) => {
  const id = createId();
  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO national_questions
        (id, school_id, grade, subject, topic, difficulty, prompt, correct_option,
         explanation, points, created_by, created_by_model, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        id, schoolId, String(data.grade), data.subject, data.topic || '',
        data.difficulty || 'Standard', data.prompt, Number(data.correctOption),
        data.explanation || '', Math.max(1, Number(data.points) || 1),
        userId, role === 'admin' ? 'User' : 'Teacher',
      ]
    );
    for (const [index, option] of data.options.entries()) {
      await connection.execute(
        'INSERT INTO national_question_options (question_id, option_index, option_text) VALUES (?, ?, ?)',
        [id, index, option]
      );
    }
  });
  return loadBankQuestion({ schoolId, questionId: id });
};

const loadBankQuestion = async ({ schoolId, questionId }) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM national_questions WHERE id = ? AND school_id = ? LIMIT 1',
    [questionId, schoolId]
  );
  if (!rows.length) return null;
  const [options] = await getMysqlPool().execute(
    'SELECT option_index, option_text FROM national_question_options WHERE question_id = ? ORDER BY option_index',
    [questionId]
  );
  const question = rows[0];
  return {
    ...mapQuestion(question, options.map((row) => row.option_text)),
    schoolId: question.school_id,
    grade: question.grade,
    subject: question.subject,
    topic: question.topic,
    difficulty: question.difficulty,
  };
};

const canManageQuestion = (user, question) => question && (
  user.role === 'admin' || (
    question.created_by_model === 'Teacher'
    && String(question.created_by) === String(user.userId)
  )
);

const updateBankQuestion = async ({ schoolId, questionId, user, data }) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM national_questions WHERE id = ? AND school_id = ? LIMIT 1',
    [questionId, schoolId]
  );
  if (!rows.length || !canManageQuestion(user, rows[0])) return null;
  const existing = rows[0];
  const fields = {
    grade: data.grade === undefined ? existing.grade : String(data.grade),
    subject: data.subject === undefined ? existing.subject : data.subject,
    topic: data.topic === undefined ? existing.topic : data.topic,
    difficulty: data.difficulty === undefined ? existing.difficulty : data.difficulty,
    prompt: data.prompt === undefined ? existing.prompt : data.prompt,
    correctOption: data.correctOption === undefined ? Number(existing.correct_option) : Number(data.correctOption),
    explanation: data.explanation === undefined ? existing.explanation : data.explanation,
    points: data.points === undefined ? Number(existing.points) : Math.max(1, Number(data.points) || 1),
  };
  const options = data.options === undefined
    ? (await getMysqlPool().execute(
      'SELECT option_index, option_text FROM national_question_options WHERE question_id = ? ORDER BY option_index',
      [questionId]
    ))[0].map((row) => row.option_text)
    : data.options;
  await withTransaction(async (connection) => {
    await connection.execute(
      `UPDATE national_questions
       SET grade = ?, subject = ?, topic = ?, difficulty = ?, prompt = ?,
           correct_option = ?, explanation = ?, points = ?, updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [
        fields.grade, fields.subject, fields.topic, fields.difficulty, fields.prompt,
        fields.correctOption, fields.explanation, fields.points, questionId, schoolId,
      ]
    );
    if (data.options !== undefined) {
      await connection.execute('DELETE FROM national_question_options WHERE question_id = ?', [questionId]);
      for (const [index, option] of options.entries()) {
        await connection.execute(
          'INSERT INTO national_question_options (question_id, option_index, option_text) VALUES (?, ?, ?)',
          [questionId, index, option]
        );
      }
    }
  });
  return loadBankQuestion({ schoolId, questionId });
};

const deleteBankQuestion = async ({ schoolId, questionId, user }) =>
  withTransaction(async (connection) => {
    const [rows] = await connection.execute(
      'SELECT * FROM national_questions WHERE id = ? AND school_id = ? LIMIT 1',
      [questionId, schoolId]
    );
    if (!rows.length || !canManageQuestion(user, rows[0])) return false;
    await connection.execute('DELETE FROM national_question_options WHERE question_id = ?', [questionId]);
    await connection.execute('DELETE FROM national_questions WHERE id = ? AND school_id = ?', [questionId, schoolId]);
    return true;
  });

const listResources = async ({ schoolId, grade, subject, user }) => {
  const conditions = ['school_id = ?'];
  const params = [schoolId];
  if (grade !== undefined) {
    conditions.push('grade = ?');
    params.push(String(grade));
  }
  if (subject) {
    conditions.push('subject = ?');
    params.push(subject);
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT * FROM national_resources WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params
  );
  return {
    resources: rows.map((row) => ({
      _id: row.id,
      schoolId: row.school_id,
      title: row.title,
      description: row.description,
      grade: row.grade,
      subject: row.subject,
      topic: row.topic,
      type: row.type,
      url: row.url,
      fileName: row.file_name,
      createdBy: row.created_by,
      createdByModel: row.created_by_model,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      canManage: user.role === 'admin' || (
        user.role === 'teacher' && row.created_by_model === 'Teacher'
        && String(row.created_by) === String(user.userId)
      ),
    })),
  };
};

const createResource = async ({ schoolId, userId, role, data }) => {
  const id = createId();
  await getMysqlPool().execute(
    `INSERT INTO national_resources
      (id, school_id, title, description, grade, subject, topic, type, url,
       file_name, created_by, created_by_model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
    [
      id, schoolId, data.title, data.description || '', String(data.grade),
      data.subject, data.topic || '', data.type || 'other', data.url,
      data.fileName || '', userId, role === 'admin' ? 'User' : 'Teacher',
    ]
  );
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM national_resources WHERE id = ? AND school_id = ? LIMIT 1',
    [id, schoolId]
  );
  const row = rows[0];
  return {
    _id: row.id,
    schoolId: row.school_id,
    title: row.title,
    description: row.description,
    grade: row.grade,
    subject: row.subject,
    topic: row.topic,
    type: row.type,
    url: row.url,
    fileName: row.file_name,
    createdBy: row.created_by,
    createdByModel: row.created_by_model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canManage: true,
  };
};

const deleteResource = async ({ schoolId, resourceId, user }) =>
  withTransaction(async (connection) => {
    const [rows] = await connection.execute(
      'SELECT created_by, created_by_model FROM national_resources WHERE id = ? AND school_id = ? LIMIT 1',
      [resourceId, schoolId]
    );
    if (!rows.length) return { error: { status: 404, message: 'Resource not found' } };
    const row = rows[0];
    const owned = row.created_by_model === 'Teacher'
      && String(row.created_by) === String(user.userId);
    if (user.role !== 'admin' && !owned) {
      return { error: { status: 403, message: 'You cannot remove this resource' } };
    }
    await connection.execute(
      'DELETE FROM national_resources WHERE id = ? AND school_id = ?',
      [resourceId, schoolId]
    );
    return { deleted: true };
  });

module.exports = {
  canManageQuestion,
  canTeachGrade,
  createBankQuestion,
  createExam,
  createResource,
  deleteBankQuestion,
  deleteExam,
  deleteResource,
  getAttempt,
  getExamById,
  getExamForStudent,
  getStudentGrade,
  listExams,
  listQuestionBank,
  listResources,
  loadBankQuestion,
  loadExam,
  saveAnswers,
  startAttempt,
  submitAttempt,
  updateBankQuestion,
  updateStatus,
  verifyManager,
};
