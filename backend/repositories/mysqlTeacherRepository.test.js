jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { listTeachers } = require('./mysqlTeacherRepository');

describe('MySQL teacher repository', () => {
  let pool;

  beforeEach(() => {
    pool = { execute: jest.fn() };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('lists tenant teachers with qualifications and without credentials', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'teacher-id',
          school_id: 'school-id',
          name: 'Teacher',
          email: 'teacher@example.com',
          password: 'hashed-password',
          password_reset_token: 'reset-token',
          is_active: 1,
          is_class_teacher: 0,
          soft_delete: 0,
          class_teacher_of: null,
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[
        {
          teacher_id: 'teacher-id',
          degree: 'B.Ed',
          university: 'Example University',
          year: '2020',
          percentage_cgpa: '80%',
        },
      ]]);

    const result = await listTeachers({
      schoolId: 'school-id',
      page: '1',
      limit: '10',
      search: 'Teacher',
    });

    expect(pool.execute.mock.calls[0][0]).toContain('school_id = ? AND soft_delete = FALSE');
    expect(pool.execute.mock.calls[0][1]).toEqual([
      'school-id',
      '%Teacher%',
      '%Teacher%',
      '%Teacher%',
      10,
      0,
    ]);
    expect(result.teachers[0]).toMatchObject({
      _id: 'teacher-id',
      name: 'Teacher',
      isActive: true,
      qualifications: [{
        degree: 'B.Ed',
        university: 'Example University',
        percentageCGPA: '80%',
      }],
    });
    expect(result.teachers[0]).not.toHaveProperty('password');
    expect(result.teachers[0]).not.toHaveProperty('passwordResetToken');
    expect(result.pagination).toEqual({ total: 1, pages: 1, currentPage: 1 });
  });
});
