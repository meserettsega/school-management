jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

jest.mock('./mysqlDashboardRepository', () => ({
  listComplaints: jest.fn(),
  listNotices: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { listComplaints, listNotices } = require('./mysqlDashboardRepository');
const {
  addComplaintComment,
  assignComplaint,
  createComplaint,
  createNotice,
  deleteNotice,
  markNoticeAsRead,
  resolveComplaint,
  updateComplaintStatus,
  updateNotice,
} = require('./mysqlCommunicationRepository');

describe('MySQL communication repository', () => {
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
    listNotices.mockResolvedValue({ notices: [{ _id: 'notice-id' }] });
    listComplaints.mockResolvedValue({ complaints: [{ _id: 'complaint-id' }] });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('creates a notice and its attachments atomically', async () => {
    connection.execute
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const notice = await createNotice({
      schoolId: 'school-id',
      userId: 'teacher-id',
      role: 'teacher',
      data: {
        title: 'Update',
        content: 'New information',
        targetAudience: 'Teachers',
        attachments: ['https://example.test/notice.pdf'],
      },
    });

    expect(notice._id).toBe('notice-id');
    expect(connection.execute.mock.calls[0][1]).toContain('Teacher');
    expect(connection.execute.mock.calls[1][1]).toEqual([
      expect.any(String),
      'https://example.test/notice.pdf',
    ]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('updates notice fields and replaces attachments within school scope', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'notice-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const notice = await updateNotice({
      schoolId: 'school-id',
      noticeId: 'notice-id',
      updates: {
        title: 'Updated',
        schoolId: 'other-school',
        attachments: ['https://example.test/new.pdf'],
      },
    });

    expect(notice._id).toBe('notice-id');
    expect(connection.execute.mock.calls[1][0]).toContain('UPDATE notices SET title = ?');
    expect(connection.execute.mock.calls[1][1]).not.toContain('other-school');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('deletes notice children before the school-scoped notice', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'notice-id' }]])
      .mockResolvedValueOnce([[
        { url: 'https://example.test/notice.pdf' },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(deleteNotice({
      schoolId: 'school-id',
      noticeId: 'notice-id',
    })).resolves.toEqual({ attachments: ['https://example.test/notice.pdf'] });
    expect(connection.execute.mock.calls[4][0]).toContain('DELETE FROM notices');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('marks notices read idempotently per user', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'notice-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(markNoticeAsRead({
      schoolId: 'school-id',
      noticeId: 'notice-id',
      userId: 'user-id',
    })).resolves.toBe(true);
    expect(pool.execute.mock.calls[1][0]).toContain('ON DUPLICATE KEY UPDATE');
  });

  test('creates a complaint and stores attachment metadata', async () => {
    connection.execute
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const complaint = await createComplaint({
      schoolId: 'school-id',
      userId: 'student-id',
      role: 'student',
      data: {
        title: 'Request',
        description: 'Please help',
        category: 'Academic',
        attachments: ['https://example.test/file.pdf'],
      },
    });

    expect(complaint._id).toBe('complaint-id');
    expect(connection.execute.mock.calls[0][1]).toContain('Student');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('assigns complaints only to a user or teacher in the same school', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'complaint-id' }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ id: 'teacher-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const complaint = await assignComplaint({
      schoolId: 'school-id',
      complaintId: 'complaint-id',
      assignedTo: 'teacher-id',
    });

    expect(complaint._id).toBe('complaint-id');
    expect(connection.execute.mock.calls[2][1]).toEqual(['teacher-id', 'school-id']);
    expect(connection.execute.mock.calls[3][1]).toContain('Teacher');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('resolves a complaint with its resolution text', async () => {
    connection.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);

    const complaint = await resolveComplaint({
      schoolId: 'school-id',
      complaintId: 'complaint-id',
      resolution: 'Completed',
    });

    expect(complaint._id).toBe('complaint-id');
    expect(connection.execute.mock.calls[0][1]).toEqual([
      'Completed',
      'complaint-id',
      'school-id',
    ]);
  });

  test('rejects unsupported complaint status values', async () => {
    await expect(updateComplaintStatus({
      schoolId: 'school-id',
      complaintId: 'complaint-id',
      status: 'Closed',
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.execute).not.toHaveBeenCalled();
  });

  test('adds a school-scoped complaint comment', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'complaint-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const complaint = await addComplaintComment({
      schoolId: 'school-id',
      complaintId: 'complaint-id',
      userId: 'teacher-id',
      role: 'teacher',
      comment: 'I will follow up',
    });

    expect(complaint._id).toBe('complaint-id');
    expect(connection.execute.mock.calls[1][1]).toEqual([
      'complaint-id',
      'teacher-id',
      'Teacher',
      'I will follow up',
    ]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
});
