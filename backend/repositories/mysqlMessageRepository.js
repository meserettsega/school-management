const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const participants = {
  User: { table: 'users', role: 'admin', label: 'Administrator' },
  Teacher: { table: 'teachers', role: 'teacher', label: 'Teacher' },
  Student: { table: 'students', role: 'student', label: 'Student' },
  Family: { table: 'families', role: 'family', label: 'Family' },
};

const allowedRecipients = {
  admin: ['Teacher', 'Family'],
  teacher: ['User', 'Student', 'Family'],
  student: ['User', 'Teacher'],
  family: ['User', 'Teacher'],
};

const pageValue = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const getParticipant = async (connection, model, userId, schoolId) => {
  const participant = participants[model];
  if (!participant) return null;
  const roleFilter = model === 'User' ? "AND role = 'admin'" : '';
  const [rows] = await connection.execute(
    `SELECT id, name, email, avatar FROM ${participant.table}
     WHERE id = ? AND school_id = ? AND is_active = TRUE ${roleFilter}
     LIMIT 1`,
    [userId, schoolId]
  );
  return rows[0] || null;
};

const contact = (row, role) => ({
  _id: row.id,
  name: row.name,
  email: row.email,
  avatar: row.avatar,
  role,
});

const getContacts = async ({ schoolId, userRole }) => {
  const pool = getMysqlPool();
  const contacts = [];
  const queries = [];
  if (['family', 'teacher', 'student'].includes(userRole)) {
    queries.push(['User', "role = 'admin'"]);
  }
  if (['family', 'admin'].includes(userRole)) queries.push(['Teacher', null]);
  if (['admin', 'teacher'].includes(userRole)) queries.push(['Family', null]);

  for (const [model, roleFilter] of queries) {
    const participant = participants[model];
    const [rows] = await pool.execute(
      `SELECT id, name, email, avatar FROM ${participant.table}
       WHERE school_id = ? AND is_active = TRUE ${roleFilter ? `AND ${roleFilter}` : ''}
       ORDER BY name`,
      [schoolId]
    );
    contacts.push(...rows.map((row) => contact(row, participant.label)));
  }
  return contacts;
};

const getMessageRows = async ({ schoolId, userId, direction, otherUserId, isRead, limit, offset }) => {
  const pool = getMysqlPool();
  const values = [schoolId];
  let where = 'messages.school_id = ?';
  if (direction === 'by-id') {
    where += ' AND messages.id = ?';
    values.push(userId);
  } else if (direction === 'inbox') {
    where += ' AND messages.recipient_id = ?';
    values.push(userId);
    if (isRead !== undefined) {
      where += ' AND messages.is_read = ?';
      values.push(isRead);
    }
  } else if (direction === 'sent') {
    where += ' AND messages.sender_id = ?';
    values.push(userId);
  } else if (direction === 'conversation') {
    where += ` AND ((messages.sender_id = ? AND messages.recipient_id = ?)
      OR (messages.sender_id = ? AND messages.recipient_id = ?))`;
    values.push(userId, otherUserId, otherUserId, userId);
  }

  let order = 'messages.created_at DESC';
  if (direction === 'conversation') order = 'messages.created_at ASC';
  let paging = '';
  if (limit !== undefined) {
    paging = ' LIMIT ? OFFSET ?';
    values.push(limit, offset);
  }

  const [rows] = await pool.execute(
    `SELECT messages.*,
       COALESCE(sender_user.id, sender_teacher.id, sender_student.id, sender_family.id) AS sender_profile_id,
       COALESCE(sender_user.name, sender_teacher.name, sender_student.name, sender_family.name) AS sender_name,
       COALESCE(sender_user.email, sender_teacher.email, sender_student.email, sender_family.email) AS sender_email,
       COALESCE(sender_user.avatar, sender_teacher.avatar, sender_student.avatar, sender_family.avatar) AS sender_avatar,
       COALESCE(recipient_user.id, recipient_teacher.id, recipient_student.id, recipient_family.id) AS recipient_profile_id,
       COALESCE(recipient_user.name, recipient_teacher.name, recipient_student.name, recipient_family.name) AS recipient_name,
       COALESCE(recipient_user.email, recipient_teacher.email, recipient_student.email, recipient_family.email) AS recipient_email,
       COALESCE(recipient_user.avatar, recipient_teacher.avatar, recipient_student.avatar, recipient_family.avatar) AS recipient_avatar
     FROM messages
     LEFT JOIN users sender_user ON messages.sender_model = 'User'
       AND sender_user.id = messages.sender_id AND sender_user.school_id = messages.school_id
     LEFT JOIN teachers sender_teacher ON messages.sender_model = 'Teacher'
       AND sender_teacher.id = messages.sender_id AND sender_teacher.school_id = messages.school_id
     LEFT JOIN students sender_student ON messages.sender_model = 'Student'
       AND sender_student.id = messages.sender_id AND sender_student.school_id = messages.school_id
     LEFT JOIN families sender_family ON messages.sender_model = 'Family'
       AND sender_family.id = messages.sender_id AND sender_family.school_id = messages.school_id
     LEFT JOIN users recipient_user ON messages.recipient_model = 'User'
       AND recipient_user.id = messages.recipient_id AND recipient_user.school_id = messages.school_id
     LEFT JOIN teachers recipient_teacher ON messages.recipient_model = 'Teacher'
       AND recipient_teacher.id = messages.recipient_id AND recipient_teacher.school_id = messages.school_id
     LEFT JOIN students recipient_student ON messages.recipient_model = 'Student'
       AND recipient_student.id = messages.recipient_id AND recipient_student.school_id = messages.school_id
     LEFT JOIN families recipient_family ON messages.recipient_model = 'Family'
       AND recipient_family.id = messages.recipient_id AND recipient_family.school_id = messages.school_id
     WHERE ${where}
     ORDER BY ${order}${paging}`,
    values
  );
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const [attachments] = await pool.execute(
    `SELECT message_id, url FROM message_attachments WHERE message_id IN (${placeholders}) ORDER BY id`,
    ids
  );
  const attachmentsByMessage = new Map();
  for (const attachment of attachments) {
    if (!attachmentsByMessage.has(attachment.message_id)) {
      attachmentsByMessage.set(attachment.message_id, []);
    }
    attachmentsByMessage.get(attachment.message_id).push(attachment.url);
  }

  return rows.map((row) => ({
    _id: row.id,
    schoolId: row.school_id,
    senderId: row.sender_profile_id
      ? {
          _id: row.sender_profile_id,
          name: row.sender_name,
          email: row.sender_email,
          avatar: row.sender_avatar,
        }
      : row.sender_id,
    senderModel: row.sender_model,
    recipientId: row.recipient_profile_id
      ? {
          _id: row.recipient_profile_id,
          name: row.recipient_name,
          email: row.recipient_email,
          avatar: row.recipient_avatar,
        }
      : row.recipient_id,
    recipientModel: row.recipient_model,
    subject: row.subject,
    message: row.message,
    attachments: attachmentsByMessage.get(row.id) || [],
    isRead: Boolean(row.is_read),
    readAt: row.read_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
};

const getMessage = async ({ schoolId, messageId }) => {
  const rows = await getMessageRows({
    schoolId,
    userId: messageId,
    direction: 'by-id',
  });
  return rows[0] || null;
};

const countMessages = async ({ schoolId, userId, direction, isRead }) => {
  const values = [schoolId];
  let where = 'school_id = ?';
  if (direction === 'inbox') {
    where += ' AND recipient_id = ?';
    values.push(userId);
  }
  if (direction === 'sent') {
    where += ' AND sender_id = ?';
    values.push(userId);
  }
  if (direction === 'inbox' && isRead !== undefined) {
    where += ' AND is_read = ?';
    values.push(isRead);
  }
  const [rows] = await getMysqlPool().execute(
    `SELECT COUNT(*) AS total FROM messages WHERE ${where}`,
    values
  );
  return Number(rows[0]?.total || 0);
};

const sendMessage = async ({ schoolId, senderId, senderRole, recipientId, subject, message, attachments }) => {
  const sender = participants[{ admin: 'User', teacher: 'Teacher', student: 'Student', family: 'Family' }[senderRole]];
  if (!sender) {
    const error = new Error('Messaging is not available for this role');
    error.statusCode = 403;
    throw error;
  }
  if (!Array.isArray(attachments) && attachments !== undefined) {
    const error = new Error('Attachments must be an array');
    error.statusCode = 400;
    throw error;
  }

  const pool = getMysqlPool();
  let recipientModel = null;
  for (const model of allowedRecipients[senderRole] || []) {
    const row = await getParticipant(pool, model, recipientId, schoolId);
    if (row) {
      recipientModel = model;
      break;
    }
  }
  if (!recipientModel) {
    const error = new Error('Recipient not found in this school');
    error.statusCode = 404;
    throw error;
  }

  const messageId = crypto.randomBytes(12).toString('hex');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO messages
        (id, school_id, sender_id, sender_model, recipient_id, recipient_model,
         subject, message, is_read, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, FALSE, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [messageId, schoolId, senderId, sender.role, recipientId, recipientModel, subject || null, message]
    );
    for (const url of attachments || []) {
      await connection.execute(
        'INSERT INTO message_attachments (message_id, url) VALUES (?, ?)',
        [messageId, url]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getMessage({ schoolId, messageId });
};

const getInbox = async ({ schoolId, userId, page, limit, isRead }) => {
  const safePage = pageValue(page, 1);
  const safeLimit = pageValue(limit, 10);
  const offset = (safePage - 1) * safeLimit;
  const readFilter = isRead === undefined ? undefined : isRead === 'true';
  const messages = await getMessageRows({
    schoolId,
    userId,
    direction: 'inbox',
    isRead: readFilter,
    limit: safeLimit,
    offset,
  });
  const total = await countMessages({ schoolId, userId, direction: 'inbox', isRead: readFilter });
  return { messages, pagination: { total, pages: Math.ceil(total / safeLimit) } };
};

const getSent = async ({ schoolId, userId, page, limit }) => {
  const safePage = pageValue(page, 1);
  const safeLimit = pageValue(limit, 10);
  const offset = (safePage - 1) * safeLimit;
  const messages = await getMessageRows({
    schoolId,
    userId,
    direction: 'sent',
    limit: safeLimit,
    offset,
  });
  const total = await countMessages({ schoolId, userId, direction: 'sent' });
  return { messages, pagination: { total, pages: Math.ceil(total / safeLimit) } };
};

const getConversation = async ({ schoolId, userId, otherUserId, page, limit }) => {
  const safePage = pageValue(page, 1);
  const safeLimit = pageValue(limit, 50);
  const messages = await getMessageRows({
    schoolId,
    userId,
    direction: 'conversation',
    otherUserId,
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  });
  return { messages };
};

const markAsRead = async ({ schoolId, userId, messageId }) => {
  const [result] = await getMysqlPool().execute(
    `UPDATE messages SET is_read = TRUE, read_at = CURRENT_TIMESTAMP(3),
     updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ? AND recipient_id = ? AND school_id = ?`,
    [messageId, userId, schoolId]
  );
  if (result.affectedRows === 0) return null;
  return getMessage({ schoolId, messageId });
};

const deleteMessage = async ({ schoolId, userId, messageId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT id FROM messages WHERE id = ? AND school_id = ?
       AND (sender_id = ? OR recipient_id = ?) FOR UPDATE`,
      [messageId, schoolId, userId, userId]
    );
    if (rows.length === 0) {
      await connection.rollback();
      return false;
    }
    await connection.execute('DELETE FROM message_attachments WHERE message_id = ?', [messageId]);
    await connection.execute('DELETE FROM messages WHERE id = ? AND school_id = ?', [messageId, schoolId]);
    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getUnreadCount = async ({ schoolId, userId }) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT COUNT(*) AS total FROM messages WHERE school_id = ? AND recipient_id = ? AND is_read = FALSE',
    [schoolId, userId]
  );
  return Number(rows[0]?.total || 0);
};

module.exports = {
  deleteMessage,
  getContacts,
  getConversation,
  getInbox,
  getSent,
  getUnreadCount,
  markAsRead,
  sendMessage,
};
