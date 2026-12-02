const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');
const { listComplaints, listNotices } = require('./mysqlDashboardRepository');

const createId = () => crypto.randomBytes(12).toString('hex');
const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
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

const insertAttachments = async (connection, table, foreignKey, entityId, attachments) => {
  for (const url of attachments) {
    if (!url) continue;
    await connection.execute(
      `INSERT INTO ${table} (${foreignKey}, url) VALUES (?, ?)`,
      [entityId, url]
    );
  }
};

const getNoticeById = async ({ schoolId, noticeId }) => {
  const result = await listNotices({
    schoolId,
    noticeId,
    page: 1,
    limit: 1,
  });
  return result.notices[0] || null;
};

const createNotice = async ({ schoolId, userId, role, data }) => {
  const noticeId = createId();
  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO notices
         (id, school_id, title, category, content, created_by, created_by_model,
          target_audience, target_class_id, target_user_id, is_pinned, priority,
          expires_at, exam_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        noticeId,
        schoolId,
        data.title,
        data.category || 'General',
        data.content,
        userId,
        role === 'teacher' ? 'Teacher' : 'User',
        data.targetAudience,
        data.targetClassId || null,
        data.targetUserId || null,
        data.isPinned ? 1 : 0,
        data.priority || 'Medium',
        data.expiresAt || null,
        data.examId || null,
      ]
    );
    await insertAttachments(
      connection,
      'notice_attachments',
      'notice_id',
      noticeId,
      Array.isArray(data.attachments) ? data.attachments : []
    );
  });
  return getNoticeById({ schoolId, noticeId });
};

const updateNotice = async ({ schoolId, noticeId, updates }) => {
  await withTransaction(async (connection) => {
    const [existing] = await connection.execute(
      'SELECT id FROM notices WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [noticeId, schoolId]
    );
    if (existing.length === 0) return;

    const columns = {
      title: 'title',
      category: 'category',
      content: 'content',
      targetAudience: 'target_audience',
      targetClassId: 'target_class_id',
      targetUserId: 'target_user_id',
      isPinned: 'is_pinned',
      priority: 'priority',
      expiresAt: 'expires_at',
      examId: 'exam_id',
    };
    const assignments = [];
    const values = [];
    for (const [field, column] of Object.entries(columns)) {
      if (updates[field] === undefined) continue;
      assignments.push(`${column} = ?`);
      values.push(field === 'isPinned' ? (updates[field] ? 1 : 0) : (updates[field] || null));
    }
    if (assignments.length > 0) {
      assignments.push('updated_at = CURRENT_TIMESTAMP(3)');
      await connection.execute(
        `UPDATE notices SET ${assignments.join(', ')} WHERE id = ? AND school_id = ?`,
        [...values, noticeId, schoolId]
      );
    }

    if (Array.isArray(updates.attachments)) {
      await connection.execute(
        'DELETE FROM notice_attachments WHERE notice_id = ?',
        [noticeId]
      );
      await insertAttachments(
        connection,
        'notice_attachments',
        'notice_id',
        noticeId,
        updates.attachments
      );
    }
  });
  return getNoticeById({ schoolId, noticeId });
};

const deleteNotice = async ({ schoolId, noticeId }) => withTransaction(async (connection) => {
  const [rows] = await connection.execute(
    'SELECT id FROM notices WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
    [noticeId, schoolId]
  );
  if (rows.length === 0) return null;

  const [attachments] = await connection.execute(
    'SELECT url FROM notice_attachments WHERE notice_id = ? ORDER BY id',
    [noticeId]
  );
  await connection.execute('DELETE FROM notice_views WHERE notice_id = ?', [noticeId]);
  await connection.execute('DELETE FROM notice_attachments WHERE notice_id = ?', [noticeId]);
  await connection.execute(
    'DELETE FROM notices WHERE id = ? AND school_id = ?',
    [noticeId, schoolId]
  );
  return { attachments: attachments.map((row) => row.url) };
});

const markNoticeAsRead = async ({ schoolId, noticeId, userId }) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT id FROM notices WHERE id = ? AND school_id = ? LIMIT 1',
    [noticeId, schoolId]
  );
  if (rows.length === 0) return false;
  await getMysqlPool().execute(
    `INSERT INTO notice_views (notice_id, user_id, viewed_date)
     VALUES (?, ?, CURRENT_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE viewed_date = CURRENT_TIMESTAMP(3)`,
    [noticeId, userId]
  );
  return true;
};

const getComplaintById = async ({ schoolId, complaintId }) => {
  const result = await listComplaints({
    schoolId,
    complaintId,
    page: 1,
    limit: 1,
  });
  return result.complaints[0] || null;
};

const createComplaint = async ({ schoolId, userId, role, data }) => {
  const complaintId = createId();
  const raisedByModel = role === 'admin' ? 'User' : role === 'teacher' ? 'Teacher' : 'Student';
  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO complaints
         (id, school_id, raised_by, raised_by_model, title, description, category,
          priority, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        complaintId,
        schoolId,
        userId,
        raisedByModel,
        data.title,
        data.description,
        data.category,
        data.priority || 'Medium',
      ]
    );
    await insertAttachments(
      connection,
      'complaint_attachments',
      'complaint_id',
      complaintId,
      Array.isArray(data.attachments) ? data.attachments : []
    );
  });
  return getComplaintById({ schoolId, complaintId });
};

const assignComplaint = async ({ schoolId, complaintId, assignedTo }) => {
  await withTransaction(async (connection) => {
    const [complaints] = await connection.execute(
      'SELECT id FROM complaints WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [complaintId, schoolId]
    );
    if (complaints.length === 0) throw httpError(404, 'Complaint not found');

    const [users] = await connection.execute(
      'SELECT id FROM users WHERE id = ? AND school_id = ? LIMIT 1',
      [assignedTo, schoolId]
    );
    let assignedToModel = 'User';
    if (users.length === 0) {
      const [teachers] = await connection.execute(
        'SELECT id FROM teachers WHERE id = ? AND school_id = ? LIMIT 1',
        [assignedTo, schoolId]
      );
      if (teachers.length === 0) throw httpError(404, 'Assigned user not found');
      assignedToModel = 'Teacher';
    }

    await connection.execute(
      `UPDATE complaints
       SET assigned_to = ?, assigned_to_model = ?, status = 'In Progress',
           updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [assignedTo, assignedToModel, complaintId, schoolId]
    );
  });
  return getComplaintById({ schoolId, complaintId });
};

const resolveComplaint = async ({ schoolId, complaintId, resolution }) => {
  await withTransaction(async (connection) => {
    const [result] = await connection.execute(
      `UPDATE complaints
       SET status = 'Resolved', resolution = ?, resolved_date = CURRENT_TIMESTAMP(3),
           updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [resolution || null, complaintId, schoolId]
    );
    if (result.affectedRows === 0) throw httpError(404, 'Complaint not found');
  });
  return getComplaintById({ schoolId, complaintId });
};

const addComplaintComment = async ({ schoolId, complaintId, userId, role, comment }) => {
  const userModel = role === 'admin' ? 'User' : role === 'teacher' ? 'Teacher' : 'Student';
  await withTransaction(async (connection) => {
    const [complaints] = await connection.execute(
      'SELECT id FROM complaints WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [complaintId, schoolId]
    );
    if (complaints.length === 0) throw httpError(404, 'Complaint not found');
    await connection.execute(
      `INSERT INTO complaint_comments
         (complaint_id, user_id, user_model, comment, created_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP(3))`,
      [complaintId, userId, userModel, comment]
    );
    await connection.execute(
      'UPDATE complaints SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND school_id = ?',
      [complaintId, schoolId]
    );
  });
  return getComplaintById({ schoolId, complaintId });
};

const updateComplaintStatus = async ({ schoolId, complaintId, status, resolution }) => {
  const allowedStatuses = new Set(['Pending', 'In Progress', 'Resolved']);
  if (status && !allowedStatuses.has(status)) {
    throw httpError(400, 'Invalid complaint status');
  }
  const assignments = [];
  const params = [];
  if (status) {
    assignments.push('status = ?');
    params.push(status);
    if (status === 'Resolved') {
      assignments.push('resolved_date = CURRENT_TIMESTAMP(3)');
    }
  }
  if (resolution !== undefined) {
    assignments.push('resolution = ?');
    params.push(resolution);
  }
  if (assignments.length === 0) {
    return getComplaintById({ schoolId, complaintId });
  }
  assignments.push('updated_at = CURRENT_TIMESTAMP(3)');
  params.push(complaintId, schoolId);
  const [complaints] = await getMysqlPool().execute(
    'SELECT id FROM complaints WHERE id = ? AND school_id = ? LIMIT 1',
    [complaintId, schoolId]
  );
  if (complaints.length === 0) throw httpError(404, 'Complaint not found');
  await getMysqlPool().execute(
    `UPDATE complaints SET ${assignments.join(', ')} WHERE id = ? AND school_id = ?`,
    params
  );
  return getComplaintById({ schoolId, complaintId });
};

module.exports = {
  addComplaintComment,
  assignComplaint,
  createComplaint,
  createNotice,
  deleteNotice,
  getComplaintById,
  getNoticeById,
  markNoticeAsRead,
  resolveComplaint,
  updateComplaintStatus,
  updateNotice,
};
