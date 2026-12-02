jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  createStudent,
  deleteStudent,
  getStudentById,
  listStudents,
  promoteStudent,
  updateStudent,
} = require('./mysqlStudentRepository');

describe('MySQL student repository', () => {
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

  test('lists only students for the requested school and returns class details', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'student-id',
          school_id: 'school-id',
          name: 'Student',
          email: 'student@example.com',
          password: 'hashed-password',
          password_reset_token: 'reset-token',
          class_id: 'class-id',
          class_standard: '1',
          class_division: 'A',
          is_active: 1,
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]]);

    const result = await listStudents({
      schoolId: 'school-id',
      page: '1',
      limit: '10',
      user: { role: 'admin' },
    });

    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 10, 0]);
    expect(result.students[0]).toMatchObject({
      _id: 'student-id',
      schoolId: 'school-id',
      classId: { _id: 'class-id', standard: '1', division: 'A' },
    });
    expect(result.students[0]).not.toHaveProperty('password');
    expect(result.students[0]).not.toHaveProperty('passwordResetToken');
    expect(result.pagination).toEqual({ total: 1, pages: 1, currentPage: 1 });
  });

  test('loads a student profile and class only within the requested school', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'student-id',
        school_id: 'school-id',
        name: 'Student',
        password: 'hashed-password',
        class_id: 'class-id',
        class_standard: '1',
        class_division: 'A',
        is_active: 1,
      },
    ]]);

    const student = await getStudentById({
      schoolId: 'school-id',
      studentId: 'student-id',
    });

    expect(student).toMatchObject({
      _id: 'student-id',
      classId: { _id: 'class-id', standard: '1', division: 'A' },
      isActive: true,
    });
    expect(student).not.toHaveProperty('password');
    expect(pool.execute.mock.calls[0][1]).toEqual(['student-id', 'school-id']);
  });

  test('creates a student in MySQL without Mongoose and commits the transaction', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ code: 'SCHOOL', name: 'Example School' }]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute.mockImplementationOnce(async (_sql, params) => [[
      {
        id: params[0],
        school_id: 'school-id',
        name: 'Student',
        email: 'student@example.com',
        password: 'hashed-password',
        allergies: '',
        medical_conditions: '',
        disability: '',
        class_id: null,
        is_active: 1,
      },
    ]]);

    const student = await createStudent({
      schoolId: 'school-id',
      data: {
        name: 'Student',
        email: 'STUDENT@example.com',
        password: 'hashed-password',
        registrationNumber: 'REG-1',
      },
    });

    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls[4][0]).toContain('INSERT INTO students');
    expect(student).toMatchObject({
      _id: expect.any(String),
      name: 'Student',
      email: 'student@example.com',
      allergies: '',
    });
    expect(student).not.toHaveProperty('password');
  });

  test('updates student data and class counts within one school-scoped transaction', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ class_id: 'old-class' }]])
      .mockResolvedValueOnce([[{ id: 'new-class', division: 'B' }]])
      .mockResolvedValueOnce([[{ code: 'SCHOOL', name: 'Example School' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'student-id',
        school_id: 'school-id',
        class_id: 'new-class',
        class_standard: '2',
        class_division: 'B',
        name: 'Student',
        is_active: 1,
      },
    ]]);

    const student = await updateStudent({
      schoolId: 'school-id',
      studentId: 'student-id',
      data: { classId: 'new-class', division: 'B', name: 'Student' },
    });

    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls[3][0]).toContain('UPDATE students');
    expect(connection.execute.mock.calls[4][1]).toEqual(['old-class', 'school-id']);
    expect(connection.execute.mock.calls[5][1]).toEqual(['new-class', 'school-id']);
    expect(student.classId).toMatchObject({ _id: 'new-class', standard: '2', division: 'B' });
  });

  test('promotes only within school and removes student foreign-key rows transactionally', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ class_id: 'old-class' }]])
      .mockResolvedValueOnce([[{ id: 'new-class', division: 'B' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute.mockResolvedValueOnce([[]]);

    const promoted = await promoteStudent({
      schoolId: 'school-id',
      studentId: 'student-id',
      classId: 'new-class',
    });

    expect(promoted).toBeNull();
    expect(connection.execute.mock.calls[1][1]).toEqual(['new-class', 'school-id']);
    expect(connection.execute.mock.calls[2][1]).toEqual(['old-class', 'school-id']);
    expect(connection.execute.mock.calls[3][1]).toEqual(['new-class', 'school-id']);
    expect(connection.execute.mock.calls[4][1]).toEqual(['new-class', 'B', 'student-id', 'school-id']);

    connection.execute.mockReset();
    connection.beginTransaction.mockClear();
    connection.commit.mockClear();
    connection.release.mockClear();
    connection.execute
      .mockResolvedValueOnce([[
        {
          id: 'student-id',
          school_id: 'school-id',
          class_id: 'old-class',
          photo: 'https://files.example/photo.png',
          documents: '{"id":"https://files.example/id.pdf"}',
        },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const deleted = await deleteStudent({ schoolId: 'school-id', studentId: 'student-id' });

    expect(deleted).toMatchObject({
      _id: 'student-id',
      photo: 'https://files.example/photo.png',
      documents: { id: 'https://files.example/id.pdf' },
    });
    expect(connection.execute.mock.calls[0][1]).toEqual(['student-id', 'school-id']);
    expect(connection.execute.mock.calls[10][0]).toContain('DELETE FROM students');
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });
});
