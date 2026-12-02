const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const createId = () => crypto.randomBytes(12).toString('hex');
const parsePage = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
};
const parseLimit = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 1000) : 10;
};

const mapEvent = (row, attachments = [], includeCreator = true) => ({
  _id: row.id,
  schoolId: row.school_id,
  name: row.name,
  description: row.description,
  eventType: row.event_type,
  startDate: row.start_date,
  endDate: row.end_date,
  location: row.location,
  isHoliday: Boolean(row.is_holiday),
  attachments,
  createdBy: includeCreator && row.creator_name
    ? {
      _id: row.created_by,
      name: row.creator_name,
      ...(row.creator_email === undefined ? {} : { email: row.creator_email }),
    }
    : row.created_by,
  createdByModel: row.created_by_model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const loadEvents = async (rows, pool = getMysqlPool(), includeCreator = true) => {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const [attachments] = await pool.execute(
    `SELECT event_id, url FROM event_attachments
     WHERE event_id IN (${placeholders}) ORDER BY id`,
    ids
  );
  const attachmentsByEvent = attachments.reduce((map, row) => {
    const values = map.get(row.event_id) || [];
    values.push(row.url);
    map.set(row.event_id, values);
    return map;
  }, new Map());
  return rows.map((row) => mapEvent(
    row,
    attachmentsByEvent.get(row.id) || [],
    includeCreator
  ));
};

const eventSelect = `SELECT e.*, COALESCE(u.name, t.name) AS creator_name,
                            COALESCE(u.email, t.email) AS creator_email
                     FROM events e
                     LEFT JOIN users u ON e.created_by_model = 'User' AND u.id = e.created_by
                     LEFT JOIN teachers t ON e.created_by_model = 'Teacher' AND t.id = e.created_by`;

const listEvents = async ({
  schoolId,
  eventType,
  upcoming,
  page: pageValue,
  limit: limitValue,
}) => {
  const page = parsePage(pageValue);
  const limit = parseLimit(limitValue);
  const conditions = ['e.school_id = ?'];
  const params = [schoolId];
  if (eventType) {
    conditions.push('e.event_type = ?');
    params.push(eventType);
  }
  if (upcoming === true || upcoming === 'true') {
    conditions.push('e.start_date >= ?');
    params.push(new Date());
  }
  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [totals]] = await Promise.all([
    pool.execute(
      `${eventSelect} WHERE ${where}
       ORDER BY e.start_date ASC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM events e WHERE ${where}`, params),
  ]);
  const total = Number(totals[0]?.total || 0);
  const events = await loadEvents(rows, pool);
  for (const event of events) {
    if (event.createdBy && typeof event.createdBy === 'object') {
      delete event.createdBy.email;
    }
  }
  return {
    events,
    pagination: { total, pages: Math.ceil(total / limit) },
  };
};

const getEventById = async ({ schoolId, eventId, includeCreatorEmail = true }) => {
  const [rows] = await getMysqlPool().execute(
    `${eventSelect} WHERE e.school_id = ? AND e.id = ? LIMIT 1`,
    [schoolId, eventId]
  );
  if (rows.length === 0) return null;
  const [event] = await loadEvents(rows, getMysqlPool(), true);
  if (!includeCreatorEmail && event.createdBy && typeof event.createdBy === 'object') {
    delete event.createdBy.email;
  }
  return event;
};

const insertAttachments = async (connection, eventId, attachments) => {
  for (const url of attachments) {
    if (!url) continue;
    await connection.execute(
      'INSERT INTO event_attachments (event_id, url) VALUES (?, ?)',
      [eventId, url]
    );
  }
};

const withTransaction = async (operation) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const createEvent = async ({ schoolId, userId, role, data }) => {
  const eventId = createId();
  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO events
         (id, school_id, name, description, event_type, start_date, end_date, location,
          is_holiday, created_by, created_by_model, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        eventId,
        schoolId,
        data.name,
        data.description || null,
        data.eventType,
        data.startDate,
        data.endDate || null,
        data.location || null,
        data.isHoliday ? 1 : 0,
        userId,
        role === 'teacher' ? 'Teacher' : 'User',
      ]
    );
    await insertAttachments(connection, eventId, Array.isArray(data.attachments) ? data.attachments : []);
  });
  return getEventById({ schoolId, eventId });
};

const updateEvent = async ({ schoolId, eventId, updates }) => {
  await withTransaction(async (connection) => {
    const [existing] = await connection.execute(
      'SELECT id FROM events WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [eventId, schoolId]
    );
    if (existing.length === 0) return;

    const columns = {
      name: 'name',
      description: 'description',
      eventType: 'event_type',
      startDate: 'start_date',
      endDate: 'end_date',
      location: 'location',
      isHoliday: 'is_holiday',
    };
    const assignments = [];
    const values = [];
    for (const [field, column] of Object.entries(columns)) {
      if (updates[field] === undefined) continue;
      assignments.push(`${column} = ?`);
      values.push(field === 'isHoliday' ? (updates[field] ? 1 : 0) : updates[field]);
    }
    if (assignments.length > 0) {
      assignments.push('updated_at = CURRENT_TIMESTAMP(3)');
      await connection.execute(
        `UPDATE events SET ${assignments.join(', ')} WHERE id = ? AND school_id = ?`,
        [...values, eventId, schoolId]
      );
    }

    if (Array.isArray(updates.attachments)) {
      await connection.execute('DELETE FROM event_attachments WHERE event_id = ?', [eventId]);
      await insertAttachments(connection, eventId, updates.attachments);
    }
  });
  return getEventById({ schoolId, eventId });
};

const deleteEvent = async ({ schoolId, eventId }) => withTransaction(async (connection) => {
  const [events] = await connection.execute(
    'SELECT id FROM events WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
    [eventId, schoolId]
  );
  if (events.length === 0) return false;
  await connection.execute('DELETE FROM event_attachments WHERE event_id = ?', [eventId]);
  await connection.execute(
    'DELETE FROM events WHERE id = ? AND school_id = ?',
    [eventId, schoolId]
  );
  return true;
});

const listCalendarEvents = async ({ schoolId, startDate, endDate }) => {
  const [rows] = await getMysqlPool().execute(
    `${eventSelect}
     WHERE e.school_id = ? AND e.start_date <= ? AND e.end_date >= ?
     ORDER BY e.start_date ASC`,
    [schoolId, endDate, startDate]
  );
  return loadEvents(rows, getMysqlPool(), false);
};

module.exports = {
  createEvent,
  deleteEvent,
  getEventById,
  listCalendarEvents,
  listEvents,
  updateEvent,
};
