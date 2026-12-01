jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { createStudent, listStudents } = require('./mysqlStudentRepository');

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
});
