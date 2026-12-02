jest.mock('../models/School', () => ({
  findOne: jest.fn(),
}));

jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const School = require('../models/School');
const { getMysqlPool } = require('../config/mysqlDatabase');
const { findSchoolByCode } = require('./schoolCode');

describe('findSchoolByCode', () => {
  let originalDbEngine;
  let pool;

  beforeEach(() => {
    originalDbEngine = process.env.DB_ENGINE;
    process.env.DB_ENGINE = 'mysql';
    pool = { execute: jest.fn() };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    if (originalDbEngine === undefined) {
      delete process.env.DB_ENGINE;
    } else {
      process.env.DB_ENGINE = originalDbEngine;
    }
    jest.clearAllMocks();
  });

  test('looks up school codes in MySQL instead of calling Mongoose', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'school-id',
        name: 'Example School',
        code: 'ABC123',
        admin_id: 'admin-id',
        email: 'school@example.com',
        phone: '555-0100',
        address: '{"city":"Example"}',
        is_active: 1,
      },
    ]]);

    await expect(findSchoolByCode(' abc123 ')).resolves.toMatchObject({
      _id: 'school-id',
      name: 'Example School',
      code: 'ABC123',
      adminId: 'admin-id',
      address: { city: 'Example' },
      isActive: true,
    });

    expect(pool.execute).toHaveBeenCalledWith(
      'SELECT * FROM schools WHERE code = ? LIMIT 1',
      ['ABC123']
    );
    expect(School.findOne).not.toHaveBeenCalled();
  });
});
