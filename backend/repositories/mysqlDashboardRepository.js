const { getMysqlPool } = require('../config/mysqlDatabase');

const parsePage = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
};

const parseLimit = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 1000) : 10;
};

const paging = (pageValue, limitValue) => {
  const page = parsePage(pageValue);
  const limit = parseLimit(limitValue);
  return { page, limit, offset: (page - 1) * limit };
};

const resultPagination = (total, page, limit) => ({
  total,
  pages: Math.ceil(total / limit),
  currentPage: page,
});

const mapFamily = (row, children, responsibilities) => ({
  _id: row.id,
  schoolId: row.school_id,
  schoolCode: row.school_code,
  schoolName: row.school_name,
  familyId: row.family_id,
  name: row.name,
  email: row.email,
  phone: row.phone,
  role: row.role,
  avatar: row.avatar,
  isActive: Boolean(row.is_active),
  lastLogin: row.last_login,
  firstName: row.first_name,
  lastName: row.last_name,
  gender: row.gender,
  dateOfBirth: row.date_of_birth,
  relationshipToStudent: row.relationship_to_student,
  preferredContact: {
    phone: row.preferred_contact_phone,
    email: row.preferred_contact_email,
  },
  children,
  communicationPreferences: {
    absenceReasonApproval: Boolean(row.absence_reason_approval),
    feeNotifications: Boolean(row.fee_notifications),
    resultAlerts: Boolean(row.result_alerts),
    eventAlerts: Boolean(row.event_alerts),
    smsAlerts: Boolean(row.sms_alerts),
  },
  responsibilities,
  notes: row.notes,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const listFamilies = async ({
  schoolId,
  page: pageValue,
  limit: limitValue,
  search,
  familyId,
}) => {
  const { page, limit, offset } = paging(pageValue, limitValue);
  const conditions = ['school_id = ?'];
  const params = [schoolId];

  if (familyId) {
    conditions.push('id = ?');
    params.push(familyId);
  }
  if (search) {
    conditions.push('(name LIKE ? OR email LIKE ? OR family_id LIKE ?)');
    const searchTerm = `%${search}%`;
    params.push(searchTerm, searchTerm, searchTerm);
  }

  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [countRows]] = await Promise.all([
    pool.execute(
      `SELECT * FROM families WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM families WHERE ${where}`, params),
  ]);
  const total = Number(countRows[0]?.total || 0);
  if (rows.length === 0) {
    return { families: [], pagination: resultPagination(total, page, limit) };
  }

  const familyIds = rows.map((row) => row.id);
  const placeholders = familyIds.map(() => '?').join(', ');
  const [[childRows], [responsibilityRows]] = await Promise.all([
    pool.execute(
      `SELECT fc.family_id, fc.student_id, fc.relation, fc.student_name, fc.student_class,
              fc.admission_number, fc.status, s.name AS linked_student_name,
              s.admission_number AS linked_admission_number, s.roll_number,
              s.class_id, c.standard, c.division
       FROM family_children fc
       LEFT JOIN students s ON s.id = fc.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       WHERE fc.family_id IN (${placeholders})
       ORDER BY fc.position`,
      familyIds
    ),
    pool.execute(
      `SELECT family_id, responsibility FROM family_responsibilities
       WHERE family_id IN (${placeholders}) ORDER BY position`,
      familyIds
    ),
  ]);

  const childrenByFamily = new Map();
  for (const child of childRows) {
    const children = childrenByFamily.get(child.family_id) || [];
    children.push({
      studentId: child.linked_student_name ? {
        _id: child.student_id,
        name: child.linked_student_name,
        admissionNumber: child.linked_admission_number,
        rollNumber: child.roll_number,
        classId: child.class_id ? {
          _id: child.class_id,
          standard: child.standard,
          division: child.division,
        } : null,
        division: child.division,
      } : child.student_id,
      relation: child.relation,
      studentName: child.student_name,
      studentClass: child.student_class,
      admissionNumber: child.admission_number,
      status: child.status,
    });
    childrenByFamily.set(child.family_id, children);
  }

  const responsibilitiesByFamily = new Map();
  for (const row of responsibilityRows) {
    const responsibilities = responsibilitiesByFamily.get(row.family_id) || [];
    responsibilities.push(row.responsibility);
    responsibilitiesByFamily.set(row.family_id, responsibilities);
  }

  return {
    families: rows.map((row) => mapFamily(
      row,
      childrenByFamily.get(row.id) || [],
      responsibilitiesByFamily.get(row.id) || []
    )),
    pagination: resultPagination(total, page, limit),
  };
};

const listExams = async ({ schoolId, classId, page: pageValue, limit: limitValue }) => {
  const { page, limit, offset } = paging(pageValue, limitValue);
  const conditions = ['e.school_id = ?'];
  const params = [schoolId];
  if (classId) {
    conditions.push('e.class_id = ?');
    params.push(classId);
  }
  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [countRows]] = await Promise.all([
    pool.execute(
      `SELECT e.*, c.standard, c.division, c.student_count,
              s.name AS subject_name, s.code AS subject_code
       FROM exams e
       LEFT JOIN classes c ON c.id = e.class_id
       LEFT JOIN subjects s ON s.id = e.subject_id
       WHERE ${where}
       ORDER BY e.date DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM exams e WHERE ${where}`, params),
  ]);
  const total = Number(countRows[0]?.total || 0);

  return {
    exams: rows.map((row) => ({
      _id: row.id,
      schoolId: row.school_id,
      name: row.name,
      classId: row.standard === null ? null : {
        _id: row.class_id,
        standard: row.standard,
        division: row.division,
        studentCount: row.student_count,
      },
      subjectId: row.subject_id && row.subject_name ? {
        _id: row.subject_id,
        name: row.subject_name,
        code: row.subject_code,
      } : null,
      date: row.date,
      startTime: row.start_time,
      endTime: row.end_time,
      totalMarks: Number(row.total_marks),
      passingMarks: Number(row.passing_marks),
      duration: row.duration,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    pagination: resultPagination(total, page, limit),
  };
};

const mapNotice = (row, attachments) => ({
  _id: row.id,
  schoolId: row.school_id,
  title: row.title,
  category: row.category,
  content: row.content,
  createdBy: row.created_by_name ? { _id: row.created_by, name: row.created_by_name } : row.created_by,
  createdByModel: row.created_by_model,
  attachments,
  targetAudience: row.target_audience,
  targetClassId: row.target_class_id,
  targetUserId: row.target_user_id,
  isPinned: Boolean(row.is_pinned),
  priority: row.priority,
  expiresAt: row.expires_at,
  examId: row.exam_id ? {
    _id: row.exam_id,
    name: row.exam_name,
    date: row.exam_date,
  } : null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const listNotices = async ({
  schoolId,
  userId,
  role,
  noticeId,
  isPinned,
  page: pageValue,
  limit: limitValue,
}) => {
  const { page, limit, offset } = paging(pageValue, limitValue);
  const conditions = ['n.school_id = ?'];
  const params = [schoolId];

  if (noticeId) {
    conditions.push('n.id = ?');
    params.push(noticeId);
  }
  if (isPinned !== undefined) {
    conditions.push('n.is_pinned = ?');
    params.push(isPinned === true || isPinned === 'true' ? 1 : 0);
  }
  if (userId) {
    const audience = role === 'student' ? 'Students' : role === 'teacher' ? 'Teachers' : '';
    conditions.push('(n.target_audience = ? OR n.target_user_id = ? OR n.target_audience = ?)');
    params.push('All', userId, audience || '__no_matching_audience__');
  }

  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [countRows]] = await Promise.all([
    pool.execute(
      `SELECT n.*, COALESCE(u.name, t.name) AS created_by_name,
              e.name AS exam_name, e.date AS exam_date
       FROM notices n
       LEFT JOIN users u ON n.created_by_model = 'User' AND u.id = n.created_by
       LEFT JOIN teachers t ON n.created_by_model = 'Teacher' AND t.id = n.created_by
       LEFT JOIN exams e ON e.id = n.exam_id
       WHERE ${where}
       ORDER BY n.is_pinned DESC, n.created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM notices n WHERE ${where}`, params),
  ]);
  const total = Number(countRows[0]?.total || 0);
  let attachmentsByNotice = new Map();

  if (rows.length > 0) {
    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(', ');
    const [attachmentRows] = await pool.execute(
      `SELECT notice_id, url FROM notice_attachments WHERE notice_id IN (${placeholders})`,
      ids
    );
    attachmentsByNotice = attachmentRows.reduce((map, row) => {
      const attachments = map.get(row.notice_id) || [];
      attachments.push(row.url);
      map.set(row.notice_id, attachments);
      return map;
    }, new Map());
  }

  return {
    notices: rows.map((row) => mapNotice(row, attachmentsByNotice.get(row.id) || [])),
    pagination: { total, pages: Math.ceil(total / limit) },
  };
};

const listComplaints = async ({
  schoolId,
  userId,
  complaintId,
  status,
  category,
  page: pageValue,
  limit: limitValue,
}) => {
  const { page, limit, offset } = paging(pageValue, limitValue);
  const conditions = ['c.school_id = ?'];
  const params = [schoolId];
  if (userId) {
    conditions.push('c.raised_by = ?');
    params.push(userId);
  }
  if (complaintId) {
    conditions.push('c.id = ?');
    params.push(complaintId);
  }
  if (status) {
    conditions.push('c.status = ?');
    params.push(status);
  }
  if (category) {
    conditions.push('c.category = ?');
    params.push(category);
  }

  const where = conditions.join(' AND ');
  const pool = getMysqlPool();
  const [[rows], [countRows]] = await Promise.all([
    pool.execute(
      `SELECT c.*,
              COALESCE(ru.name, rt.name, rs.name) AS raised_by_name,
              COALESCE(ru.email, rt.email, rs.email) AS raised_by_email,
              COALESCE(ru.role, rt.role, rs.role) AS raised_by_role,
              COALESCE(au.name, at.name) AS assigned_to_name,
              COALESCE(au.email, at.email) AS assigned_to_email
       FROM complaints c
       LEFT JOIN users ru ON c.raised_by_model = 'User' AND ru.id = c.raised_by
       LEFT JOIN teachers rt ON c.raised_by_model = 'Teacher' AND rt.id = c.raised_by
       LEFT JOIN students rs ON c.raised_by_model = 'Student' AND rs.id = c.raised_by
       LEFT JOIN users au ON c.assigned_to_model = 'User' AND au.id = c.assigned_to
       LEFT JOIN teachers at ON c.assigned_to_model = 'Teacher' AND at.id = c.assigned_to
       WHERE ${where}
       ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    ),
    pool.execute(`SELECT COUNT(*) AS total FROM complaints c WHERE ${where}`, params),
  ]);
  const total = Number(countRows[0]?.total || 0);
  let attachmentsByComplaint = new Map();
  let commentsByComplaint = new Map();

  if (rows.length > 0) {
    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(', ');
    const [attachmentRows] = await pool.execute(
      `SELECT complaint_id, url FROM complaint_attachments WHERE complaint_id IN (${placeholders})`,
      ids
    );
    attachmentsByComplaint = attachmentRows.reduce((map, row) => {
      const attachments = map.get(row.complaint_id) || [];
      attachments.push(row.url);
      map.set(row.complaint_id, attachments);
      return map;
    }, new Map());

    const [commentRows] = await pool.execute(
      `SELECT cc.*, COALESCE(u.name, t.name, s.name) AS commenter_name
       FROM complaint_comments cc
       LEFT JOIN users u ON cc.user_model = 'User' AND u.id = cc.user_id
       LEFT JOIN teachers t ON cc.user_model = 'Teacher' AND t.id = cc.user_id
       LEFT JOIN students s ON cc.user_model = 'Student' AND s.id = cc.user_id
       WHERE cc.complaint_id IN (${placeholders}) ORDER BY cc.created_at`,
      ids
    );
    commentsByComplaint = commentRows.reduce((map, row) => {
      const comments = map.get(row.complaint_id) || [];
      comments.push({
        _id: row.id,
        userId: row.commenter_name
          ? { _id: row.user_id, name: row.commenter_name }
          : row.user_id,
        userModel: row.user_model,
        comment: row.comment,
        createdAt: row.created_at,
      });
      map.set(row.complaint_id, comments);
      return map;
    }, new Map());
  }

  return {
    complaints: rows.map((row) => ({
      _id: row.id,
      schoolId: row.school_id,
      raisedBy: row.raised_by_name ? {
        _id: row.raised_by,
        name: row.raised_by_name,
        email: row.raised_by_email,
        role: row.raised_by_role,
      } : row.raised_by,
      raisedByModel: row.raised_by_model,
      title: row.title,
      description: row.description,
      category: row.category,
      status: row.status,
      priority: row.priority,
      assignedTo: row.assigned_to
        ? (row.assigned_to_name
          ? { _id: row.assigned_to, name: row.assigned_to_name, email: row.assigned_to_email }
          : row.assigned_to)
        : null,
      assignedToModel: row.assigned_to_model,
      resolution: row.resolution,
      resolvedDate: row.resolved_date,
      attachments: attachmentsByComplaint.get(row.id) || [],
      comments: commentsByComplaint.get(row.id) || [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    pagination: { total, pages: Math.ceil(total / limit) },
  };
};

const listFeeStructures = async (schoolId) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM fee_structures WHERE school_id = ? ORDER BY created_at DESC',
    [schoolId]
  );
  return rows.map((row) => ({
    _id: row.id,
    schoolId: row.school_id,
    standard: row.standard,
    totalAmount: Number(row.total_amount),
    totalMonths: row.total_months,
    totalInstallments: row.total_installments,
    academicYear: row.academic_year,
    q1Amount: Number(row.q1_amount),
    q2Amount: Number(row.q2_amount),
    q3Amount: Number(row.q3_amount),
    q4Amount: Number(row.q4_amount),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
};

const listStudentFeesByStandard = async ({ schoolId, standard }) => {
  const pool = getMysqlPool();
  const [rows] = await pool.execute(
    `SELECT sf.*, s.name AS student_name, s.email AS student_email,
            s.roll_number, c.standard, c.division
     FROM student_fees sf
     INNER JOIN classes c ON c.id = sf.class_id
     INNER JOIN students s ON s.id = sf.student_id
     WHERE sf.school_id = ? AND c.standard = ?
     ORDER BY s.name`,
    [schoolId, standard]
  );

  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const [installmentRows] = await pool.execute(
    `SELECT student_fee_id, installment_number, paid_date
     FROM student_fee_installments WHERE student_fee_id IN (${placeholders})`,
    ids
  );
  const installmentsByFee = installmentRows.reduce((map, row) => {
    const installments = map.get(row.student_fee_id) || [];
    installments.push(row);
    map.set(row.student_fee_id, installments);
    return map;
  }, new Map());

  return rows.map((row) => {
    const installments = installmentsByFee.get(row.id) || [];
    return {
      _id: row.id,
      schoolId: row.school_id,
      studentId: {
        _id: row.student_id,
        name: row.student_name,
        email: row.student_email,
        rollNumber: row.roll_number,
      },
      classId: {
        _id: row.class_id,
        standard: row.standard,
        division: row.division,
      },
      q1Status: row.q1_status,
      q2Status: row.q2_status,
      q3Status: row.q3_status,
      q4Status: row.q4_status,
      q1PaidDate: row.q1_paid_date,
      q2PaidDate: row.q2_paid_date,
      q3PaidDate: row.q3_paid_date,
      q4PaidDate: row.q4_paid_date,
      paidInstallments: installments.map((item) => item.installment_number),
      paidDates: Object.fromEntries(installments.map((item) => [
        item.installment_number,
        item.paid_date,
      ])),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
};

module.exports = {
  listComplaints,
  listExams,
  listFamilies,
  listFeeStructures,
  listNotices,
  listStudentFeesByStandard,
};
