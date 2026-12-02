jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

jest.mock('./mysqlAcademicRepository', () => ({
  createClass: jest.fn(),
  createSubject: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { createClass, createSubject } = require('./mysqlAcademicRepository');
const {
  createHomework,
  deleteHomework,
  gradeHomework,
  listHomework,
  listStudentHomework,
  submitHomework,
} = require('./mysqlHomeworkRepository');

describe('MySQL homework repository', () => {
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
    createClass.mockReset();
    createSubject.mockReset();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('lists homework with school-scoped filters, populated references, and submissions', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'homework-id',
          school_id: 'school-id',
          class_id: 'class-id',
          class_standard: '1',
          class_division: 'A',
          subject_id: 'subject-id',
          subject_name: 'Math',
          teacher_id: 'teacher-id',
          teacher_name: 'Teacher',
          title: 'Assignment',
          due_date: '2025-01-02',
          submitted_count: 1,
        },
      ]])
      .mockResolvedValueOnce([[
        {
          homework_id: 'homework-id',
          student_id: 'student-id',
          status: 'Submitted',
          marks: '8',
          reason_for_missing: '',
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]]);

    const result = await listHomework({
      schoolId: 'school-id',
      classId: 'class-id',
      subjectId: 'subject-id',
      page: '1',
      limit: '10',
    });

    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'class-id', 'subject-id', 10, 0]);
    expect(pool.execute.mock.calls[2][1]).toEqual(['school-id', 'class-id', 'subject-id']);
    expect(result.homework[0]).toMatchObject({
      _id: 'homework-id',
      classId: { _id: 'class-id', standard: '1', division: 'A' },
      subjectId: { _id: 'subject-id', name: 'Math' },
      teacherId: { _id: 'teacher-id', name: 'Teacher' },
      submissions: [{ studentId: 'student-id', status: 'Submitted', marks: 8 }],
    });
    expect(result.pagination).toEqual({ total: 1, pages: 1 });
  });

  test('creates assigned homework using the requested school and teacher', async () => {
    createClass.mockResolvedValue({ _id: 'class-id' });
    createSubject.mockResolvedValue({ _id: 'subject-id' });
    pool.execute
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{
        id: 'teacher-id',
        is_class_teacher: 0,
        class_teacher_of: null,
      }]])
      .mockResolvedValueOnce([[{ id: 1 }]])
      .mockResolvedValueOnce([[{ total: 4 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        {
          id: 'homework-id',
          school_id: 'school-id',
          class_id: 'class-id',
          class_standard: '1',
          class_division: 'A',
          subject_id: 'subject-id',
          subject_name: 'Math',
          teacher_id: 'teacher-id',
          teacher_name: 'Teacher',
          title: 'Assignment',
          due_date: '2025-01-02',
          total_students: 4,
          submitted_count: 0,
        },
      ]])
      .mockResolvedValueOnce([[]]);

    const homework = await createHomework({
      schoolId: 'school-id',
      teacherId: 'teacher-id',
      data: {
        classStandard: '1',
        classDivision: 'A',
        subjectName: 'Math',
        title: 'Assignment',
        dueDate: '2025-01-02',
      },
    });

    expect(createClass).toHaveBeenCalledWith({
      schoolId: 'school-id',
      standard: '1',
      division: 'A',
    });
    expect(createSubject).toHaveBeenCalledWith({
      schoolId: 'school-id',
      data: { name: 'Math', code: 'MATH' },
    });
    expect(pool.execute.mock.calls[3][1]).toEqual(['teacher-id', 'school-id']);
    expect(pool.execute.mock.calls[4][1]).toEqual(['teacher-id', 'subject-id', 'class-id']);
    expect(homework).toMatchObject({ _id: 'homework-id', totalStudents: 4 });
  });

  test('refuses a student outside the school before adding a submission', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'homework-id', due_date: '2025-01-02' }]])
      .mockResolvedValueOnce([[]]);

    await expect(submitHomework({
      schoolId: 'school-id',
      studentId: 'other-school-student',
      homeworkId: 'homework-id',
      fileUrl: 'submission.pdf',
    })).rejects.toMatchObject({ statusCode: 404 });

    expect(connection.execute).toHaveBeenCalledTimes(2);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('returns student homework count only within the student school and class', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ class_id: 'class-id' }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ total: 3 }]]);

    const result = await listStudentHomework({
      schoolId: 'school-id',
      studentId: 'student-id',
    });

    expect(pool.execute.mock.calls[0][1]).toEqual(['student-id', 'school-id']);
    expect(pool.execute.mock.calls[2][1]).toEqual(['school-id', 'class-id']);
    expect(result).toEqual({ homework: [], pagination: { total: 3 } });
  });

  test('grades and deletes homework within the requested school', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'homework-id' }]])
      .mockResolvedValueOnce([[
        { student_id: 'student-id', status: 'Submitted', marks: null },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ id: 'homework-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const submission = await gradeHomework({
      schoolId: 'school-id',
      homeworkId: 'homework-id',
      studentId: 'student-id',
      marks: 9,
      feedback: 'Good',
    });
    const deleted = await deleteHomework({ schoolId: 'school-id', homeworkId: 'homework-id' });

    expect(submission).toMatchObject({ studentId: 'student-id', marks: 9, feedback: 'Good' });
    expect(deleted).toBe(true);
    expect(connection.execute.mock.calls[0][1]).toEqual(['homework-id', 'school-id']);
    expect(connection.execute.mock.calls[4][0]).toContain('DELETE FROM homework_submissions');
    expect(connection.commit).toHaveBeenCalledTimes(2);
  });
});
