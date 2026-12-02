jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  deleteFeeStructure,
  getStudentOwnFee,
  payFullFee,
  setFeeStructure,
  updateInstallment,
} = require('./mysqlFeeRepository');

describe('MySQL fee repository', () => {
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

  test('saves a fee structure and creates missing student trackers transactionally', async () => {
    connection.execute
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        { student_id: 'student-id', class_id: 'class-id' },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'structure-id',
        school_id: 'school-id',
        standard: '1',
        total_amount: '1200.00',
        total_months: 12,
        total_installments: 4,
        academic_year: '2026',
        q1_amount: '300.00',
        q2_amount: '300.00',
        q3_amount: '300.00',
        q4_amount: '300.00',
      },
    ]]);

    const result = await setFeeStructure({
      schoolId: 'school-id',
      standard: '1',
      totalAmount: 1200,
      totalMonths: 12,
      totalInstallments: 4,
      academicYear: '2026',
      installmentAmount: 300,
    });

    expect(result).toMatchObject({ _id: 'structure-id', totalAmount: 1200 });
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('deletes dependent installment rows before fee trackers', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'fee-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await deleteFeeStructure({ schoolId: 'school-id', standard: '2' });

    expect(connection.execute.mock.calls[1][0]).toContain('DELETE FROM student_fee_installments');
    expect(connection.execute.mock.calls[2][0]).toContain('DELETE FROM student_fees');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('records an installment payment and returns tenant-scoped fee data', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'fee-id' }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'fee-id',
          school_id: 'school-id',
          student_id: 'student-id',
          class_id: 'class-id',
          student_name: 'Student',
          student_email: 'student@example.com',
          standard: '1',
          division: 'A',
          q1_status: 'Paid',
          structure_id: 'structure-id',
          total_amount: '1000',
          total_installments: 4,
          q1_amount: '250',
          q2_amount: '250',
          q3_amount: '250',
          q4_amount: '250',
        },
      ]])
      .mockResolvedValueOnce([[
        { installment_number: 1, paid_date: new Date('2026-01-01T00:00:00.000Z') },
      ]]);

    const result = await updateInstallment({
      schoolId: 'school-id',
      studentId: 'student-id',
      quarter: 'q1',
      action: 'pay',
    });

    expect(result.fee).toMatchObject({
      _id: 'fee-id',
      q1Status: 'Paid',
      paidInstallments: [1],
    });
    expect(connection.execute.mock.calls[0][1]).toEqual(['school-id', 'student-id']);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('rejects invalid installment input without starting a transaction', async () => {
    await expect(updateInstallment({
      schoolId: 'school-id',
      feeId: 'fee-id',
      quarter: 'invalid',
      action: 'toggle',
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.getConnection).not.toHaveBeenCalled();
  });

  test('marks all configured installments as paid', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'fee-id', standard: '1' }]])
      .mockResolvedValueOnce([[{ total_installments: 2 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'fee-id',
          school_id: 'school-id',
          student_id: 'student-id',
          class_id: 'class-id',
          standard: '1',
          division: 'A',
          q1_status: 'Paid',
          q2_status: 'Paid',
          q3_status: 'Paid',
          q4_status: 'Paid',
        },
      ]])
      .mockResolvedValueOnce([[]]);

    const result = await payFullFee({ schoolId: 'school-id', studentId: 'student-id' });

    expect(result.fee._id).toBe('fee-id');
    expect(connection.execute).toHaveBeenCalledTimes(5);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('returns null when the student has no class or tracker', async () => {
    pool.execute
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]]);

    await expect(getStudentOwnFee({
      schoolId: 'school-id',
      studentId: 'student-id',
    })).resolves.toBeNull();
  });
});
