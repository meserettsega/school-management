jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

jest.mock('./mysqlDashboardRepository', () => ({
  listFamilies: jest.fn(),
}));

jest.mock('./mysqlFeeRepository', () => ({
  getStudentFeeReadOnly: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { listFamilies } = require('./mysqlDashboardRepository');
const { getStudentFeeReadOnly } = require('./mysqlFeeRepository');
const {
  createFamily,
  deleteFamily,
  getChildAttendance,
  getChildFeeHistory,
  getFamilyById,
  getLinkedStudent,
  linkStudent,
  unlinkStudent,
  updateFamily,
} = require('./mysqlFamilyRepository');

describe('MySQL family repository', () => {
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
    listFamilies.mockResolvedValue({
      families: [{ _id: 'family-id', children: [] }],
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('hydrates a family only inside its school', async () => {
    const family = await getFamilyById({ schoolId: 'school-id', familyId: 'family-id' });

    expect(listFamilies).toHaveBeenCalledWith({
      schoolId: 'school-id',
      familyId: 'family-id',
      page: 1,
      limit: 1,
    });
    expect(family._id).toBe('family-id');
  });

  test('creates a family and commits before returning the hydrated profile', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ code: 'SCH001', name: 'School' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const family = await createFamily({
      schoolId: 'school-id',
      familyData: {
        name: 'Parent',
        email: 'PARENT@example.com',
        password: 'hashed-password',
        children: [],
        responsibilities: [],
      },
    });

    expect(family._id).toBe('family-id');
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls[1][1]).toContain('parent@example.com');
    expect(listFamilies).toHaveBeenCalledWith({
      schoolId: 'school-id',
      familyId: expect.any(String),
      page: 1,
      limit: 1,
    });
  });

  test('does not link a student from another school', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'family-id' }]])
      .mockResolvedValueOnce([[]]);

    await expect(linkStudent({
      schoolId: 'school-id',
      familyId: 'family-id',
      studentId: 'student-id',
    })).rejects.toMatchObject({ statusCode: 404, message: 'Student not found' });

    expect(connection.execute).toHaveBeenCalledTimes(2);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('returns only linked children in school-scoped lookups', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'student-id',
        name: 'Student',
        admission_number: 'ADM-1',
        class_id: 'class-id',
        standard: '1',
        division: 'A',
      },
    ]]);

    await expect(getLinkedStudent({
      schoolId: 'school-id',
      familyId: 'family-id',
      studentId: 'student-id',
    })).resolves.toMatchObject({
      _id: 'student-id',
      classId: { _id: 'class-id', standard: '1', division: 'A' },
    });
    expect(pool.execute.mock.calls[0][1]).toEqual([
      'school-id',
      'family-id',
      'student-id',
    ]);
  });

  test('maps child attendance and filters by the linked student', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'attendance-id',
        school_id: 'school-id',
        student_id: 'student-id',
        subject_id: 'subject-id',
        subject_name: 'Math',
        subject_code: 'MATH',
        status: 'Present',
      },
    ]]);

    const records = await getChildAttendance({
      schoolId: 'school-id',
      studentId: 'student-id',
      startDate: '2026-01-01',
    });

    expect(records[0]).toMatchObject({
      _id: 'attendance-id',
      subjectId: { _id: 'subject-id', name: 'Math', code: 'MATH' },
      status: 'Present',
    });
    expect(pool.execute.mock.calls[0][1][0]).toBe('school-id');
    expect(pool.execute.mock.calls[0][1][1]).toBe('student-id');
  });

  test('reads child fee history without creating a tracker', async () => {
    const result = { fee: null, structure: null };
    getStudentFeeReadOnly.mockResolvedValueOnce(result);

    await expect(getChildFeeHistory({
      schoolId: 'school-id',
      studentId: 'student-id',
    })).resolves.toBe(result);
    expect(getStudentFeeReadOnly).toHaveBeenCalledWith({
      schoolId: 'school-id',
      studentId: 'student-id',
    });
  });

  test('deletes child and responsibility rows before the family record', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'family-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(deleteFamily({
      schoolId: 'school-id',
      familyId: 'family-id',
    })).resolves.toBe(true);

    expect(connection.execute.mock.calls[4][0]).toContain('DELETE FROM families');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('updates fields transactionally and rejects unknown family IDs', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'family-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await updateFamily({
      schoolId: 'school-id',
      familyId: 'family-id',
      updates: { name: 'Updated Parent' },
    });
    expect(connection.execute.mock.calls[1][0]).toContain('UPDATE families SET name = ?');

    connection.execute.mockResolvedValueOnce([[]]);
    await expect(updateFamily({
      schoolId: 'school-id',
      familyId: 'missing-family',
      updates: {},
    })).rejects.toMatchObject({ statusCode: 404 });
  });

  test('unlinks only the selected child from the scoped family', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'family-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const family = await unlinkStudent({
      schoolId: 'school-id',
      familyId: 'family-id',
      studentId: 'student-id',
    });

    expect(family._id).toBe('family-id');
    expect(pool.execute.mock.calls[1][1]).toEqual(['family-id', 'student-id']);
  });
});
