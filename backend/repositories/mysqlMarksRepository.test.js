jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  createExam,
  deleteExam,
  enterMark,
  getExamResult,
  listStudentMarks,
  listToppers,
  updateExam,
} = require('./mysqlMarksRepository');

describe('MySQL marks repository', () => {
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
      getConnection: jest.fn().mockResolvedValue(connection),
      execute: jest.fn(),
    };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('creates an exam only for classes and subjects in the same school', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([[{ id: 'subject-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          name: 'Final',
          class_id: 'class-id',
          subject_id: 'subject-id',
          total_marks: '100',
          passing_marks: '35',
        },
      ]]);

    const exam = await createExam({
      schoolId: 'school-id',
      data: {
        name: 'Final',
        classId: 'class-id',
        subjectId: 'subject-id',
        date: '2026-12-10',
      },
    });

    expect(exam).toMatchObject({
      _id: 'exam-id',
      schoolId: 'school-id',
      classId: 'class-id',
      totalMarks: 100,
    });
    expect(pool.execute.mock.calls[0][1]).toEqual(['class-id', 'school-id']);
  });

  test('upserts marks in a tenant-scoped transaction', async () => {
    connection.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
        },
      ]])
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([[{ id: 'subject-id' }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        {
          id: 'mark-id',
          school_id: 'school-id',
          exam_id: 'exam-id',
          student_id: 'student-id',
          subject_id: 'subject-id',
          marks: '80',
          out_of_marks: '100',
          percentage: '80.00',
          pass_status: 'Pass',
        },
      ]]);

    const result = await enterMark({
      schoolId: 'school-id',
      userId: 'admin-id',
      role: 'admin',
      examId: 'exam-id',
      studentId: 'student-id',
      subjectId: 'subject-id',
      marks: 80,
      outOfMarks: 100,
      passStatus: 'Pass',
    });

    expect(result.isNew).toBe(true);
    expect(result.mark).toMatchObject({
      _id: 'mark-id',
      percentage: 80,
      passStatus: 'Pass',
    });
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  test('rejects marks for a teacher not assigned to the exam class and subject', async () => {
    connection.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
        },
      ]])
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([[{ id: 'subject-id' }]])
      .mockResolvedValueOnce([[{ id: 'teacher-id' }]])
      .mockResolvedValueOnce([[]]);

    await expect(enterMark({
      schoolId: 'school-id',
      userId: 'teacher-id',
      role: 'teacher',
      examId: 'exam-id',
      studentId: 'student-id',
      subjectId: 'subject-id',
      marks: 80,
      outOfMarks: 100,
    })).rejects.toMatchObject({ statusCode: 403 });
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('returns results with a school-scoped exam summary', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          id: 'mark-id',
          school_id: 'school-id',
          exam_id: 'exam-id',
          student_id: 'student-id',
          student_name: 'Student',
          student_email: 'student@example.com',
          subject_id: 'subject-id',
          subject_name: 'Science',
          marks: '70',
          out_of_marks: '100',
        },
        {
          id: 'mark-id-2',
          school_id: 'school-id',
          exam_id: 'exam-id',
          student_id: 'student-id-2',
          student_name: 'Student 2',
          subject_id: 'subject-id',
          subject_name: 'Science',
          marks: '30',
          out_of_marks: '100',
        },
      ]]);

    const result = await getExamResult({
      schoolId: 'school-id',
      examId: 'exam-id',
      userId: 'admin-id',
      role: 'admin',
    });

    expect(result.summary).toEqual({
      totalStudents: 2,
      topScore: 70,
      averageScore: '50.00',
      passedCount: 1,
      failedCount: 1,
    });
    expect(result.results[0].studentId.name).toBe('Student');
  });

  test('lists student marks, toppers, updates, and deletes with tenant scoping', async () => {
    pool.execute.mockResolvedValueOnce([[]]);
    await expect(listStudentMarks({
      schoolId: 'school-id',
      studentId: 'student-id',
    })).resolves.toEqual([]);
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'student-id']);

    pool.execute.mockResolvedValueOnce([[]]);
    await expect(listToppers({
      schoolId: 'school-id',
      classId: 'class-id',
      examId: 'exam-id',
      limit: '5',
    })).resolves.toEqual([]);
    expect(pool.execute.mock.calls[1][1]).toEqual([
      'school-id',
      'exam-id',
      'class-id',
      5,
    ]);

    connection.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
        },
      ]])
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([[{ id: 'subject-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
          total_marks: 100,
          passing_marks: 35,
        },
      ]]);
    await updateExam({
      schoolId: 'school-id',
      examId: 'exam-id',
      updates: { name: 'Updated', classId: 'class-id', subjectId: 'subject-id' },
      userId: 'admin-id',
      role: 'admin',
    });
    expect(connection.commit).toHaveBeenCalledTimes(1);

    connection.execute
      .mockResolvedValueOnce([[
        { id: 'exam-id', class_id: 'class-id', subject_id: 'subject-id' },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    await deleteExam({
      schoolId: 'school-id',
      examId: 'exam-id',
      userId: 'admin-id',
      role: 'admin',
    });
    expect(connection.commit).toHaveBeenCalledTimes(2);
  });
});
