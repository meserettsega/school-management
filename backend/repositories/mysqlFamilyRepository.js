const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');
const { listFamilies } = require('./mysqlDashboardRepository');
const { getStudentFeeReadOnly } = require('./mysqlFeeRepository');

const defaultResponsibilities = [
  'Link one or more children to the family profile.',
  'View attendance, marks, report cards, conduct, and teacher comments.',
  'Receive absence, result, fee, and event notifications by app or SMS.',
  'Send an absence reason for the homeroom teacher to approve.',
  'Message the homeroom teacher and request meetings.',
  'Pay fees and see receipts.',
  'See mock exam schedules, results, and weak topics.',
];

const createId = () => crypto.randomBytes(12).toString('hex');
const createFamilyNumber = () => `FAM${Math.floor(100000 + Math.random() * 900000)}`;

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

const resolveChildren = async (connection, schoolId, children = []) => {
  const normalized = [];
  for (const child of children) {
    const studentId = child && typeof child === 'object' ? child.studentId : child;
    if (!studentId) continue;

    const [students] = await connection.execute(
      `SELECT s.id, s.name, s.admission_number, c.standard, c.division
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       WHERE s.id = ? AND s.school_id = ? LIMIT 1`,
      [studentId, schoolId]
    );
    if (students.length === 0) throw httpError(404, 'Student not found');

    const student = students[0];
    const relationship = child && typeof child === 'object' ? child : {};
    normalized.push({
      studentId: student.id,
      relation: relationship.relation || relationship.relationship || 'Parent',
      studentName: student.name || '',
      studentClass: `${student.standard || ''} ${student.division || ''}`.trim(),
      admissionNumber: student.admission_number || '',
      status: relationship.status || 'Active',
    });
  }
  return normalized;
};

const insertChildren = async (connection, familyId, children) => {
  for (const [position, child] of children.entries()) {
    await connection.execute(
      `INSERT INTO family_children
         (family_id, student_id, relation, student_name, student_class, admission_number, status, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        familyId,
        child.studentId,
        child.relation,
        child.studentName,
        child.studentClass,
        child.admissionNumber,
        child.status,
        position,
      ]
    );
  }
};

const insertResponsibilities = async (connection, familyId, responsibilities) => {
  for (const [position, responsibility] of responsibilities.entries()) {
    await connection.execute(
      'INSERT INTO family_responsibilities (family_id, responsibility, position) VALUES (?, ?, ?)',
      [familyId, responsibility, position]
    );
  }
};

const getFamilyById = async ({ schoolId, familyId }) => {
  const result = await listFamilies({
    schoolId,
    familyId,
    page: 1,
    limit: 1,
  });
  return result.families[0] || null;
};

const getLinkedStudent = async ({ schoolId, familyId, studentId }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT s.*, c.standard, c.division
     FROM family_children fc
     INNER JOIN families f ON f.id = fc.family_id AND f.school_id = ?
     INNER JOIN students s ON s.id = fc.student_id AND s.school_id = f.school_id
     LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
     WHERE fc.family_id = ? AND fc.student_id = ? LIMIT 1`,
    [schoolId, familyId, studentId]
  );
  if (rows.length === 0) return null;

  const row = rows[0];
  return {
    _id: row.id,
    name: row.name,
    admissionNumber: row.admission_number,
    classId: row.class_id ? {
      _id: row.class_id,
      standard: row.standard,
      division: row.division,
    } : null,
  };
};

const getChildAttendance = async ({ schoolId, studentId, startDate, endDate }) => {
  const conditions = ['a.school_id = ?', 'a.student_id = ?'];
  const params = [schoolId, studentId];
  if (startDate) {
    conditions.push('a.date >= ?');
    params.push(new Date(startDate));
  }
  if (endDate) {
    const end = new Date(endDate);
    end.setUTCHours(23, 59, 59, 999);
    conditions.push('a.date <= ?');
    params.push(end);
  }

  const [rows] = await getMysqlPool().execute(
    `SELECT a.*, s.name AS subject_name, s.code AS subject_code,
            t.name AS teacher_name
     FROM attendance a
     LEFT JOIN subjects s ON s.id = a.subject_id
     LEFT JOIN teachers t ON t.id = a.teacher_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY a.date DESC`,
    params
  );
  return rows.map((row) => ({
    _id: row.id,
    schoolId: row.school_id,
    userId: row.student_id,
    classId: row.class_id,
    subjectId: row.subject_id
      ? { _id: row.subject_id, name: row.subject_name, code: row.subject_code }
      : null,
    teacherId: row.teacher_id
      ? { _id: row.teacher_id, name: row.teacher_name }
      : null,
    date: row.date,
    periodStartTime: row.period_start_time,
    periodEndTime: row.period_end_time,
    status: row.status,
    remarks: row.remarks,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
};

const getChildFeeHistory = async ({ schoolId, studentId }) =>
  getStudentFeeReadOnly({ schoolId, studentId });

const createFamily = async ({ schoolId, familyData }) => {
  const familyId = createId();

  await withTransaction(async (connection) => {
    const [schools] = await connection.execute(
      'SELECT code, name FROM schools WHERE id = ? LIMIT 1',
      [schoolId]
    );
    if (schools.length === 0) throw httpError(404, 'School not found');

    const children = await resolveChildren(connection, schoolId, familyData.children);
    const preferredContact = familyData.preferredContact || {};
    const communication = familyData.communicationPreferences || {};
    await connection.execute(
      `INSERT INTO families
         (id, school_id, school_code, school_name, family_id, name, email, password,
          phone, role, avatar, is_active, first_name, last_name, gender, date_of_birth,
          relationship_to_student, preferred_contact_phone, preferred_contact_email,
          absence_reason_approval, fee_notifications, result_alerts, event_alerts,
          sms_alerts, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
      [
        familyId,
        schoolId,
        schools[0].code || '',
        schools[0].name || '',
        familyData.familyId || createFamilyNumber(),
        familyData.name,
        String(familyData.email || '').trim().toLowerCase(),
        familyData.password,
        familyData.phone || null,
        familyData.role || 'family',
        familyData.avatar || null,
        familyData.isActive === false ? 0 : 1,
        familyData.firstName || '',
        familyData.lastName || '',
        familyData.gender || 'Male',
        familyData.dateOfBirth || null,
        familyData.relationshipToStudent || 'Parent',
        preferredContact.phone || '',
        preferredContact.email || '',
        communication.absenceReasonApproval === false ? 0 : 1,
        communication.feeNotifications === false ? 0 : 1,
        communication.resultAlerts === false ? 0 : 1,
        communication.eventAlerts === false ? 0 : 1,
        communication.smsAlerts ? 1 : 0,
        familyData.notes || '',
      ]
    );

    await insertChildren(connection, familyId, children);
    await insertResponsibilities(
      connection,
      familyId,
      Array.isArray(familyData.responsibilities) ? familyData.responsibilities : defaultResponsibilities
    );
  });

  return getFamilyById({ schoolId, familyId });
};

const updateFamily = async ({ schoolId, familyId, updates }) => {
  await withTransaction(async (connection) => {
    const [families] = await connection.execute(
      'SELECT id FROM families WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [familyId, schoolId]
    );
    if (families.length === 0) throw httpError(404, 'Family not found');

    const children = Array.isArray(updates.children)
      ? await resolveChildren(connection, schoolId, updates.children)
      : null;

    const fields = {
      name: 'name',
      email: 'email',
      password: 'password',
      phone: 'phone',
      avatar: 'avatar',
      isActive: 'is_active',
      firstName: 'first_name',
      lastName: 'last_name',
      gender: 'gender',
      dateOfBirth: 'date_of_birth',
      relationshipToStudent: 'relationship_to_student',
      notes: 'notes',
    };
    const assignments = [];
    const values = [];
    for (const [field, column] of Object.entries(fields)) {
      if (updates[field] === undefined) continue;
      assignments.push(`${column} = ?`);
      let value = updates[field];
      if (field === 'email') value = String(value).trim().toLowerCase();
      if (field === 'isActive') value = value ? 1 : 0;
      values.push(value);
    }

    const preferredContact = updates.preferredContact;
    if (preferredContact && typeof preferredContact === 'object') {
      for (const [field, column] of [
        ['phone', 'preferred_contact_phone'],
        ['email', 'preferred_contact_email'],
      ]) {
        if (preferredContact[field] === undefined) continue;
        assignments.push(`${column} = ?`);
        values.push(preferredContact[field]);
      }
    }

    const communication = updates.communicationPreferences;
    if (communication && typeof communication === 'object') {
      for (const [field, column] of [
        ['absenceReasonApproval', 'absence_reason_approval'],
        ['feeNotifications', 'fee_notifications'],
        ['resultAlerts', 'result_alerts'],
        ['eventAlerts', 'event_alerts'],
        ['smsAlerts', 'sms_alerts'],
      ]) {
        if (communication[field] === undefined) continue;
        assignments.push(`${column} = ?`);
        values.push(communication[field] ? 1 : 0);
      }
    }

    if (assignments.length > 0) {
      assignments.push('updated_at = CURRENT_TIMESTAMP(3)');
      await connection.execute(
        `UPDATE families SET ${assignments.join(', ')} WHERE id = ? AND school_id = ?`,
        [...values, familyId, schoolId]
      );
    }

    if (children) {
      await connection.execute('DELETE FROM family_children WHERE family_id = ?', [familyId]);
      await insertChildren(connection, familyId, children);
    }

    if (Array.isArray(updates.responsibilities)) {
      await connection.execute(
        'DELETE FROM family_responsibilities WHERE family_id = ?',
        [familyId]
      );
      await insertResponsibilities(connection, familyId, updates.responsibilities);
    }
  });

  return getFamilyById({ schoolId, familyId });
};

const deleteFamily = async ({ schoolId, familyId }) => withTransaction(async (connection) => {
  const [families] = await connection.execute(
    'SELECT id FROM families WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
    [familyId, schoolId]
  );
  if (families.length === 0) return false;

  await connection.execute('DELETE FROM family_children WHERE family_id = ?', [familyId]);
  await connection.execute('DELETE FROM family_responsibilities WHERE family_id = ?', [familyId]);
  await connection.execute(
    'DELETE FROM refresh_tokens WHERE user_model = ? AND user_id = ?',
    ['Family', familyId]
  );
  await connection.execute(
    'DELETE FROM families WHERE id = ? AND school_id = ?',
    [familyId, schoolId]
  );
  return true;
});

const linkStudent = async ({ schoolId, familyId, studentId, relation }) => {
  await withTransaction(async (connection) => {
    const [families] = await connection.execute(
      'SELECT id FROM families WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [familyId, schoolId]
    );
    if (families.length === 0) throw httpError(404, 'Family not found');

    const [students] = await connection.execute(
      `SELECT s.id, s.name, s.admission_number, c.standard, c.division
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       WHERE s.id = ? AND s.school_id = ? LIMIT 1`,
      [studentId, schoolId]
    );
    if (students.length === 0) throw httpError(404, 'Student not found');

    const [existing] = await connection.execute(
      'SELECT student_id FROM family_children WHERE family_id = ? AND student_id = ? LIMIT 1',
      [familyId, studentId]
    );
    if (existing.length > 0) {
      throw httpError(400, 'This student is already linked to this family');
    }

    const [positions] = await connection.execute(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM family_children WHERE family_id = ?',
      [familyId]
    );
    const student = students[0];
    await connection.execute(
      `INSERT INTO family_children
         (family_id, student_id, relation, student_name, student_class, admission_number, status, position)
       VALUES (?, ?, ?, ?, ?, ?, 'Active', ?)`,
      [
        familyId,
        studentId,
        relation || 'Parent',
        student.name || '',
        `${student.standard || ''} ${student.division || ''}`.trim(),
        student.admission_number || '',
        positions[0].next_position,
      ]
    );
  });

  return getFamilyById({ schoolId, familyId });
};

const unlinkStudent = async ({ schoolId, familyId, studentId }) => {
  const [families] = await getMysqlPool().execute(
    'SELECT id FROM families WHERE id = ? AND school_id = ? LIMIT 1',
    [familyId, schoolId]
  );
  if (families.length === 0) throw httpError(404, 'Family not found');
  await getMysqlPool().execute(
    'DELETE FROM family_children WHERE family_id = ? AND student_id = ?',
    [familyId, studentId]
  );
  return getFamilyById({ schoolId, familyId });
};

module.exports = {
  createFamily,
  deleteFamily,
  getChildAttendance,
  getChildFeeHistory,
  getFamilyById,
  getLinkedStudent,
  linkStudent,
  unlinkStudent,
  updateFamily,
};
