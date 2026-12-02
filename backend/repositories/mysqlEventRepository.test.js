jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  createEvent,
  deleteEvent,
  getEventById,
  listCalendarEvents,
  listEvents,
  updateEvent,
} = require('./mysqlEventRepository');

describe('MySQL event repository', () => {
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

  test('lists only the school events and maps creator and attachments', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'event-id',
          school_id: 'school-id',
          name: 'Sports Day',
          event_type: 'Sports',
          creator_name: 'Admin',
          creator_email: 'admin@example.com',
          created_by: 'admin-id',
          is_holiday: 0,
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[
        { event_id: 'event-id', url: 'https://example.test/event.pdf' },
      ]]);

    const result = await listEvents({
      schoolId: 'school-id',
      page: 1,
      limit: 10,
    });

    expect(result.events[0]).toMatchObject({
      _id: 'event-id',
      name: 'Sports Day',
      createdBy: { _id: 'admin-id', name: 'Admin' },
      attachments: ['https://example.test/event.pdf'],
    });
    expect(result.pagination).toEqual({ total: 1, pages: 1 });
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 10, 0]);
  });

  test('creates an event and its creator identity in a transaction', async () => {
    connection.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'event-id',
          school_id: 'school-id',
          name: 'Exam Day',
          event_type: 'Exam',
          created_by: 'teacher-id',
          created_by_model: 'Teacher',
          creator_name: 'Teacher',
          creator_email: 'teacher@example.com',
        },
      ]])
      .mockResolvedValueOnce([[]]);

    const event = await createEvent({
      schoolId: 'school-id',
      userId: 'teacher-id',
      role: 'teacher',
      data: {
        name: 'Exam Day',
        eventType: 'Exam',
        startDate: '2026-12-10',
        attachments: [],
      },
    });

    expect(event.name).toBe('Exam Day');
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls[0][1]).toContain('Teacher');
  });

  test('returns null for an event outside the requested school', async () => {
    pool.execute.mockResolvedValueOnce([[]]);

    await expect(getEventById({
      schoolId: 'school-id',
      eventId: 'event-id',
    })).resolves.toBeNull();
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'event-id']);
  });

  test('updates only allowed fields and replaces attachments atomically', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'event-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'event-id',
          school_id: 'school-id',
          name: 'Updated Day',
          created_by: 'admin-id',
          creator_name: 'Admin',
        },
      ]])
      .mockResolvedValueOnce([[]]);

    const event = await updateEvent({
      schoolId: 'school-id',
      eventId: 'event-id',
      updates: {
        name: 'Updated Day',
        schoolId: 'other-school',
        attachments: ['https://example.test/new.pdf'],
      },
    });

    expect(event.name).toBe('Updated Day');
    expect(connection.execute.mock.calls[1][0]).toContain('UPDATE events SET name = ?');
    expect(connection.execute.mock.calls[1][1]).not.toContain('other-school');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('deletes attachments before deleting the scoped event', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'event-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(deleteEvent({
      schoolId: 'school-id',
      eventId: 'event-id',
    })).resolves.toBe(true);

    expect(connection.execute.mock.calls[2][0]).toContain('DELETE FROM events');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('lists calendar events using the requested school and date range', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'event-id',
          school_id: 'school-id',
          name: 'Holiday',
          created_by: 'admin-id',
        },
      ]])
      .mockResolvedValueOnce([[]]);
    const startDate = new Date('2026-12-01T00:00:00.000Z');
    const endDate = new Date('2026-12-31T23:59:59.999Z');

    const events = await listCalendarEvents({ schoolId: 'school-id', startDate, endDate });

    expect(events[0].createdBy).toBe('admin-id');
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', endDate, startDate]);
  });
});
