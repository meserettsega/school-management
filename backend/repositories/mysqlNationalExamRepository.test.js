jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  createExam,
  getExamForStudent,
  listExams,
  startAttempt,
  submitAttempt,
} = require('./mysqlNationalExamRepository');

describe('MySQL national-exam repository', () => {
  let connection;
  let pool;

  beforeEach(() => {
    connection = {
      beginTransaction: jest.fn().mockResolvedValue(undefined),
      execute: jest.fn(),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      release: jest.fn(),
    };
    pool = {
      execute: jest.fn(),
      getConnection: jest.fn().mockResolvedValue(connection),
    };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('loads published exam questions and resources after checking student school and grade', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ standard: '6' }]])
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          title: 'Practice',
          grade: '6',
          status: 'published',
          duration_minutes: 30,
          attempts_allowed: 2,
        },
      ]])
      .mockResolvedValueOnce([[
        {
          id: 'question-id',
          position: 0,
          prompt: '1 + 1?',
          correct_option: 1,
          explanation: '',
          points: 2,
        },
      ]])
      .mockResolvedValueOnce([[
        { question_id: 'question-id', option_index: 0, option_text: '1' },
        { question_id: 'question-id', option_index: 1, option_text: '2' },
      ]])
      .mockResolvedValueOnce([[
        { id: 'resource-id', title: 'Review', url: '/review.pdf', type: 'study-guide' },
      ]]);

    const result = await getExamForStudent({
      schoolId: 'school-id',
      studentId: 'student-id',
      examId: 'exam-id',
    });

    expect(result.exam).toMatchObject({
      _id: 'exam-id',
      grade: '6',
      questions: [{
        _id: 'question-id',
        index: 0,
        options: ['1', '2'],
        correctOption: 1,
        points: 2,
      }],
      resources: [{ _id: 'resource-id', title: 'Review' }],
    });
    expect(pool.execute.mock.calls[0][1]).toEqual(['student-id', 'school-id']);
    expect(pool.execute.mock.calls[1][1]).toEqual(['exam-id', 'school-id']);
  });

  test('filters published exams to the authenticated student grade and maps latest attempts', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ standard: '8' }]])
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          title: 'Practice',
          grade: '8',
          status: 'published',
          duration_minutes: 45,
          attempts_allowed: 1,
          question_count: 5,
          created_at: '2025-01-01',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          id: 'attempt-id',
          exam_id: 'exam-id',
          status: 'submitted',
          score: '4',
          max_score: '5',
          started_at: '2025-01-01',
          submitted_at: '2025-01-01',
        },
      ]]);

    const result = await listExams({
      schoolId: 'school-id',
      role: 'student',
      studentId: 'student-id',
    });

    expect(pool.execute.mock.calls[1][1]).toEqual(['school-id', 'published', '8']);
    expect(pool.execute.mock.calls[2][1]).toEqual(['school-id', 'student-id', 'exam-id']);
    expect(result.exams[0]).toMatchObject({
      _id: 'exam-id',
      questionCount: 5,
      attemptCount: 1,
      latestAttempt: { _id: 'attempt-id', score: 4, maxScore: 5 },
    });
  });

  test('prevents starting an attempt when the submitted attempt limit is exhausted', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'exam-id' }]])
      .mockResolvedValueOnce([[{ total: 2 }]]);

    const result = await startAttempt({
      schoolId: 'school-id',
      studentId: 'student-id',
      examId: 'exam-id',
      durationMinutes: 30,
      attemptsAllowed: 2,
    });

    expect(result.error).toEqual({
      status: 403,
      message: 'You have used all allowed attempts',
    });
    expect(connection.execute).toHaveBeenCalledTimes(2);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('creates an exam with normalized questions and resources in one transaction', async () => {
    connection.execute
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          title: 'Practice',
          grade: '6',
          subject: 'Math',
          duration_minutes: 30,
          attempts_allowed: 1,
          status: 'published',
          created_by: 'teacher-id',
          created_by_model: 'Teacher',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          id: 'question-id',
          position: 0,
          prompt: '1 + 1?',
          correct_option: 1,
          explanation: '',
          points: 2,
        },
      ]])
      .mockResolvedValueOnce([[
        { question_id: 'question-id', option_index: 0, option_text: '1' },
        { question_id: 'question-id', option_index: 1, option_text: '2' },
      ]])
      .mockResolvedValueOnce([[]]);

    const exam = await createExam({
      schoolId: 'school-id',
      userId: 'teacher-id',
      role: 'teacher',
      data: {
        title: 'Practice',
        description: '',
        grade: '6',
        subject: 'Math',
        durationMinutes: 30,
        attemptsAllowed: 1,
        status: 'published',
        questions: [{
          prompt: '1 + 1?',
          options: ['1', '2'],
          correctOption: 1,
          points: 2,
        }],
        resources: [],
      },
    });

    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.execute).toHaveBeenCalledTimes(4);
    expect(exam).toMatchObject({
      title: 'Practice',
      createdBy: 'teacher-id',
      createdByModel: 'Teacher',
      questions: [{ prompt: '1 + 1?', options: ['1', '2'], correctOption: 1 }],
    });
  });

  test('grades and submits the locked attempt in the same transaction', async () => {
    connection.execute
      .mockResolvedValueOnce([[
        {
          id: 'attempt-id',
          school_id: 'school-id',
          exam_id: 'exam-id',
          student_id: 'student-id',
          status: 'in-progress',
          expires_at: new Date(Date.now() + 60000),
          score: null,
          max_score: null,
        },
      ]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          title: 'Practice',
          grade: '6',
          status: 'published',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          id: 'question-id',
          position: 0,
          prompt: '1 + 1?',
          correct_option: 1,
          explanation: 'Add one.',
          points: 2,
        },
      ]])
      .mockResolvedValueOnce([[
        { question_id: 'question-id', option_index: 0, option_text: '1' },
        { question_id: 'question-id', option_index: 1, option_text: '2' },
      ]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const result = await submitAttempt({
      schoolId: 'school-id',
      studentId: 'student-id',
      attemptId: 'attempt-id',
      answers: [{ questionIndex: 0, selectedOption: 1, flagged: false }],
    });

    expect(connection.execute.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(connection.execute.mock.calls[8][1].slice(1)).toEqual([
      2,
      2,
      'attempt-id',
      'school-id',
      'student-id',
    ]);
    expect(result.attempt).toMatchObject({
      _id: 'attempt-id',
      status: 'submitted',
      score: 2,
      maxScore: 2,
    });
    expect(result.review).toMatchObject({ score: 2, maxScore: 2 });
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
});
