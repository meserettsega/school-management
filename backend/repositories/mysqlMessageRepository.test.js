jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  getContacts,
  getInbox,
  getUnreadCount,
} = require('./mysqlMessageRepository');

describe('MySQL message repository', () => {
  let pool;

  beforeEach(() => {
    pool = {
      execute: jest.fn(),
      getConnection: jest.fn(),
    };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('returns only role-appropriate contacts from the current school', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        { id: 'admin-id', name: 'Admin', email: 'admin@example.com', avatar: null },
      ]])
      .mockResolvedValueOnce([[
        { id: 'teacher-id', name: 'Teacher', email: 'teacher@example.com', avatar: null },
      ]]);

    const contacts = await getContacts({
      schoolId: 'school-id',
      userRole: 'family',
    });

    expect(pool.execute).toHaveBeenCalledTimes(2);
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id']);
    expect(pool.execute.mock.calls[1][1]).toEqual(['school-id']);
    expect(contacts.map((item) => item.role)).toEqual(['Administrator', 'Teacher']);
  });

  test('loads paginated unread messages and attachments for the recipient school', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'message-id',
          school_id: 'school-id',
          sender_id: 'sender-id',
          sender_model: 'Teacher',
          recipient_id: 'recipient-id',
          recipient_model: 'User',
          message: 'Hello',
          is_read: 0,
          sender_profile_id: 'sender-id',
          sender_name: 'Teacher',
          sender_email: 'teacher@example.com',
          sender_avatar: null,
          recipient_profile_id: 'recipient-id',
          recipient_name: 'Admin',
          recipient_email: 'admin@example.com',
          recipient_avatar: null,
        },
      ]])
      .mockResolvedValueOnce([[
        { message_id: 'message-id', url: 'https://example.test/attachment.png' },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]]);

    const result = await getInbox({
      schoolId: 'school-id',
      userId: 'recipient-id',
      page: '1',
      limit: '8',
      isRead: 'false',
    });

    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'recipient-id', false, 8, 0]);
    expect(result.messages[0]).toMatchObject({
      _id: 'message-id',
      senderId: { _id: 'sender-id', name: 'Teacher' },
      recipientId: { _id: 'recipient-id', name: 'Admin' },
      isRead: false,
      attachments: ['https://example.test/attachment.png'],
    });
    expect(result.pagination).toEqual({ total: 1, pages: 1 });
  });

  test('counts unread messages within the authenticated school and recipient', async () => {
    pool.execute.mockResolvedValueOnce([[{ total: 3 }]]);

    await expect(getUnreadCount({
      schoolId: 'school-id',
      userId: 'user-id',
    })).resolves.toBe(3);

    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'user-id']);
  });
});
