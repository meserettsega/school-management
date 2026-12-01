const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const fieldColumns = {
  schoolCode: 'school_code',
  schoolName: 'school_name',
  name: 'name',
  email: 'email',
  password: 'password',
  phone: 'phone',
  role: 'role',
  avatar: 'avatar',
  isActive: 'is_active',
  teacherId: 'teacher_id',
  employeeId: 'employee_id',
  staffCode: 'staff_code',
  firstName: 'first_name',
  middleName: 'middle_name',
  lastName: 'last_name',
  gender: 'gender',
  dateOfBirth: 'date_of_birth',
  bloodGroup: 'blood_group',
  aadhaarNumber: 'aadhaar_number',
  panNumber: 'pan_number',
  nationality: 'nationality',
  maritalStatus: 'marital_status',
  alternateMobileNumber: 'alternate_mobile_number',
  emergencyContactNumber: 'emergency_contact_number',
  currentAddress: 'current_address',
  permanentAddress: 'permanent_address',
  city: 'city',
  state: 'state',
  country: 'country',
  pinCode: 'pin_code',
  designation: 'designation',
  department: 'department',
  joiningDate: 'joining_date',
  employmentType: 'employment_type',
  experience: 'experience',
  previousSchool: 'previous_school',
  employeeStatus: 'employee_status',
  reportingTo: 'reporting_to',
  salaryDetails: 'salary_details',
  isClassTeacher: 'is_class_teacher',
  classTeacherOf: 'class_teacher_of',
  documents: 'documents',
  username: 'username',
  accountStatus: 'account_status',
  createdBy: 'created_by',
  createdByModel: 'created_by_model',
  updatedBy: 'updated_by',
  updatedByModel: 'updated_by_model',
  softDelete: 'soft_delete',
};

const numericColumns = new Set(['experience']);

const mapRow = (row) => {
  const mapped = {};
  for (const [column, value] of Object.entries(row)) {
    if (['password', 'password_reset_token', 'password_reset_expires'].includes(column)) continue;
    const field = column.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    if (column === 'id') {
      mapped._id = value;
    } else if (numericColumns.has(column) && value !== null) {
      mapped[field] = Number(value);
    } else if (typeof value === 'string' && /^[\[{]/.test(value)) {
      try {
        mapped[field] = JSON.parse(value);
      } catch {
        mapped[field] = value;
      }
    } else {
      mapped[field] = value;
    }
  }
  mapped.isActive = Boolean(row.is_active);
  mapped.isClassTeacher = Boolean(row.is_class_teacher);
  mapped.softDelete = Boolean(row.soft_delete);
  return mapped;
};

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const loadTeacherDetails = async (rows) => {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const marks = ids.map(() => '?').join(', ');
  const pool = getMysqlPool();
  const [
    [subjectRows],
    [classRows],
    [classTeacherRows],
    [assignmentRows],
    [standardRows],
    [qualificationRows],
  ] = await Promise.all([
    pool.execute(
      `SELECT teacher_subjects.teacher_id, subjects.id, subjects.name, subjects.code
       FROM teacher_subjects
       INNER JOIN subjects ON subjects.id = teacher_subjects.subject_id
       INNER JOIN teachers ON teachers.id = teacher_subjects.teacher_id
         AND teachers.school_id = subjects.school_id
       WHERE teacher_subjects.teacher_id IN (${marks})`,
      ids
    ),
    pool.execute(
      `SELECT teacher_classes.teacher_id, classes.id, classes.standard, classes.division
       FROM teacher_classes
       INNER JOIN classes ON classes.id = teacher_classes.class_id
       INNER JOIN teachers ON teachers.id = teacher_classes.teacher_id
         AND teachers.school_id = classes.school_id
       WHERE teacher_classes.teacher_id IN (${marks})`,
      ids
    ),
    pool.execute(
      `SELECT teachers.id AS teacher_id, classes.id, classes.standard, classes.division
       FROM teachers
       INNER JOIN classes ON classes.id = teachers.class_teacher_of
         AND classes.school_id = teachers.school_id
       WHERE teachers.id IN (${marks})`,
      ids
    ),
    pool.execute(
      `SELECT teacher_id, subject_id, class_id FROM teacher_subject_class_assignments
       WHERE teacher_id IN (${marks}) ORDER BY id`,
      ids
    ),
    pool.execute(
      `SELECT teacher_id, subject_id, standard FROM teacher_assigned_standards
       WHERE teacher_id IN (${marks}) ORDER BY id`,
      ids
    ),
    pool.execute(
      `SELECT teacher_id, degree, university, year, percentage_cgpa
       FROM teacher_qualifications WHERE teacher_id IN (${marks}) ORDER BY id`,
      ids
    ),
  ]);
  const subjectIds = new Map();
  const classIds = new Map();
  const classTeacherOf = new Map();
  const assignments = new Map();
  const standards = new Map();
  const qualifications = new Map();
  const ensure = (map, id) => {
    if (!map.has(id)) map.set(id, []);
    return map.get(id);
  };
  for (const row of subjectRows) {
    ensure(subjectIds, row.teacher_id).push({
      _id: row.id,
      name: row.name,
      code: row.code,
    });
  }
  for (const row of classRows) {
    ensure(classIds, row.teacher_id).push({
      _id: row.id,
      standard: row.standard,
      division: row.division,
    });
  }
  for (const row of classTeacherRows) {
    classTeacherOf.set(row.teacher_id, {
      _id: row.id,
      standard: row.standard,
      division: row.division,
    });
  }
  for (const row of assignmentRows) ensure(assignments, row.teacher_id).push(row);
  for (const row of standardRows) ensure(standards, row.teacher_id).push(row);
  for (const row of qualificationRows) {
    ensure(qualifications, row.teacher_id).push({
      degree: row.degree,
      university: row.university,
      year: row.year,
      percentageCGPA: row.percentage_cgpa,
    });
  }

  const subjectsById = new Map();
  for (const values of subjectIds.values()) {
    for (const subject of values) subjectsById.set(subject._id, subject);
  }
  const classesById = new Map();
  for (const values of classIds.values()) {
    for (const classData of values) classesById.set(classData._id, classData);
  }

  return rows.map((row) => {
    const teacher = mapRow(row);
    teacher.subjectIds = subjectIds.get(row.id) || [];
    teacher.classIds = classIds.get(row.id) || [];
    teacher.classTeacherOf = classTeacherOf.get(row.id) || row.class_teacher_of || null;
    teacher.subjectClassAssignments = (assignments.get(row.id) || []).map((assignment) => ({
      subjectId: subjectsById.get(assignment.subject_id) || assignment.subject_id,
      classId: classesById.get(assignment.class_id) || assignment.class_id,
    }));
    const bySubject = new Map();
    for (const item of standards.get(row.id) || []) {
      if (!bySubject.has(item.subject_id)) bySubject.set(item.subject_id, []);
      bySubject.get(item.subject_id).push(item.standard);
    }
    teacher.assignedSubjectStandards = Array.from(bySubject, ([subjectId, subjectStandards]) => ({
      subjectId,
      standards: subjectStandards,
    }));
    teacher.qualifications = qualifications.get(row.id) || [];
    return teacher;
  });
};

const listTeachers = async ({ schoolId, page, limit, search }) => {
  const safePage = positiveInt(page, 1);
  const safeLimit = positiveInt(limit, 10);
  const offset = (safePage - 1) * safeLimit;
  const searchSql = search
    ? 'AND (LOWER(name) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR LOWER(employee_id) LIKE LOWER(?))'
    : '';
  const searchValues = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
  const pool = getMysqlPool();
  const [rows] = await pool.execute(
    `SELECT * FROM teachers
     WHERE school_id = ? AND soft_delete = FALSE ${searchSql}
     ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [schoolId, ...searchValues, safeLimit, offset]
  );
  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM teachers
     WHERE school_id = ? AND soft_delete = FALSE ${searchSql}`,
    [schoolId, ...searchValues]
  );
  const total = Number(countRows[0]?.total || 0);
  return {
    teachers: await loadTeacherDetails(rows),
    pagination: { total, pages: Math.ceil(total / safeLimit), currentPage: safePage },
  };
};

const getTeacherById = async ({ schoolId, teacherId }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT * FROM teachers
     WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1`,
    [teacherId, schoolId]
  );
  const [teacher] = await loadTeacherDetails(rows);
  return teacher || null;
};

const updateTeacher = async ({ schoolId, teacherId, adminId, data }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [existingRows] = await connection.execute(
      `SELECT class_teacher_of FROM teachers
       WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1`,
      [teacherId, schoolId]
    );
    if (!existingRows.length) {
      const error = new Error('Teacher not found');
      error.statusCode = 404;
      throw error;
    }

    const valuesByColumn = {};
    for (const [field, column] of Object.entries(fieldColumns)) {
      if (['schoolCode', 'schoolName', 'createdBy', 'createdByModel', 'updatedBy', 'updatedByModel',
        'softDelete', 'role'].includes(field)) continue;
      if (data[field] === undefined || data[field] === null) continue;
      const value = data[field];
      valuesByColumn[column] = ['salary_details', 'documents'].includes(column)
        ? JSON.stringify(value)
        : value === '' ? null : value;
    }

    if (data.classTeacherStandard && data.classTeacherDivision) {
      const [classes] = await connection.execute(
        `SELECT id FROM classes WHERE school_id = ? AND standard = ? AND division = ? LIMIT 1`,
        [schoolId, String(data.classTeacherStandard).trim(), String(data.classTeacherDivision).trim()]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      valuesByColumn.class_teacher_of = classes[0].id;
      valuesByColumn.is_class_teacher = true;
    } else if (data.isClassTeacher === false) {
      valuesByColumn.class_teacher_of = null;
      valuesByColumn.is_class_teacher = false;
    }

    if (valuesByColumn.class_teacher_of) {
      const [classes] = await connection.execute(
        'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [valuesByColumn.class_teacher_of, schoolId]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
    }

    if (data.subjectIds !== undefined) {
      const subjectIds = [...new Set(data.subjectIds || [])];
      if (subjectIds.length > 0) {
        const [subjects] = await connection.execute(
          `SELECT id FROM subjects WHERE school_id = ?
           AND id IN (${subjectIds.map(() => '?').join(', ')})`,
          [schoolId, ...subjectIds]
        );
        if (subjects.length !== subjectIds.length) {
          const error = new Error('A selected subject was not found in this school');
          error.statusCode = 400;
          throw error;
        }
      }
      await connection.execute('DELETE FROM teacher_subjects WHERE teacher_id = ?', [teacherId]);
      for (const subjectId of subjectIds) {
        await connection.execute(
          'INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES (?, ?)',
          [teacherId, subjectId]
        );
      }
    }

    if (data.classIds !== undefined) {
      const classIds = [...new Set(data.classIds || [])];
      if (classIds.length > 0) {
        const [classes] = await connection.execute(
          `SELECT id FROM classes WHERE school_id = ?
           AND id IN (${classIds.map(() => '?').join(', ')})`,
          [schoolId, ...classIds]
        );
        if (classes.length !== classIds.length) {
          const error = new Error('A selected class was not found in this school');
          error.statusCode = 400;
          throw error;
        }
      }
      await connection.execute('DELETE FROM teacher_classes WHERE teacher_id = ?', [teacherId]);
      for (const classId of classIds) {
        await connection.execute(
          'INSERT INTO teacher_classes (teacher_id, class_id) VALUES (?, ?)',
          [teacherId, classId]
        );
      }
    }

    if (data.qualifications !== undefined) {
      await connection.execute('DELETE FROM teacher_qualifications WHERE teacher_id = ?', [teacherId]);
      for (const qualification of data.qualifications || []) {
        if (!qualification.university) continue;
        await connection.execute(
          `INSERT INTO teacher_qualifications
            (teacher_id, degree, university, year, percentage_cgpa)
           VALUES (?, ?, ?, ?, ?)`,
          [
            teacherId,
            qualification.degree || null,
            qualification.university,
            qualification.year || null,
            qualification.percentageCGPA || null,
          ]
        );
      }
    }

    if (Array.isArray(data.assignedSubjectStandards)) {
      await connection.execute(
        'DELETE FROM teacher_assigned_standards WHERE teacher_id = ?',
        [teacherId]
      );
      for (const assignment of data.assignedSubjectStandards) {
        const [subjects] = await connection.execute(
          'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
          [assignment.subjectId, schoolId]
        );
        if (!subjects.length) {
          const error = new Error('A selected subject was not found in this school');
          error.statusCode = 400;
          throw error;
        }
        for (const standard of assignment.standards || []) {
          await connection.execute(
            `INSERT INTO teacher_assigned_standards (teacher_id, subject_id, standard)
             VALUES (?, ?, ?)`,
            [teacherId, assignment.subjectId, String(standard).trim()]
          );
        }
      }
    }

    const oldClassId = existingRows[0].class_teacher_of;
    if (oldClassId && oldClassId !== valuesByColumn.class_teacher_of) {
      await connection.execute(
        `UPDATE classes SET class_teacher_id = NULL
         WHERE id = ? AND school_id = ? AND class_teacher_id = ?`,
        [oldClassId, schoolId, teacherId]
      );
    }
    if (valuesByColumn.class_teacher_of) {
      await connection.execute(
        `UPDATE classes SET class_teacher_id = ?, updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ? AND school_id = ?`,
        [teacherId, valuesByColumn.class_teacher_of, schoolId]
      );
    }

    valuesByColumn.updated_by = adminId || null;
    valuesByColumn.updated_by_model = 'User';
    valuesByColumn.updated_at = new Date();
    const columns = Object.keys(valuesByColumn);
    if (columns.length > 0) {
      await connection.execute(
        `UPDATE teachers SET ${columns.map((column) => `\`${column}\` = ?`).join(', ')}
         WHERE id = ? AND school_id = ?`,
        [...columns.map((column) => valuesByColumn[column]), teacherId, schoolId]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      error.statusCode = 409;
      error.message = 'Teacher email or employee ID already exists';
    }
    throw error;
  } finally {
    connection.release();
  }
  return getTeacherById({ schoolId, teacherId });
};

const deleteTeacher = async ({ schoolId, teacherId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [teachers] = await connection.execute(
      `SELECT id, class_teacher_of FROM teachers
       WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1`,
      [teacherId, schoolId]
    );
    if (!teachers.length) {
      const error = new Error('Teacher not found');
      error.statusCode = 404;
      throw error;
    }
    await connection.execute(
      `UPDATE teachers SET soft_delete = TRUE, is_active = FALSE,
       class_teacher_of = NULL, is_class_teacher = FALSE, updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [teacherId, schoolId]
    );
    await connection.execute(
      `UPDATE classes SET class_teacher_id = NULL, updated_at = CURRENT_TIMESTAMP(3)
       WHERE class_teacher_id = ? AND school_id = ?`,
      [teacherId, schoolId]
    );
    await connection.commit();
    return teachers[0];
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const assignSubject = async ({ schoolId, teacherId, subjectId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [[teacherRows], [subjectRows]] = await Promise.all([
      connection.execute(
        'SELECT id FROM teachers WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1',
        [teacherId, schoolId]
      ),
      connection.execute(
        'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
        [subjectId, schoolId]
      ),
    ]);
    if (!teacherRows.length) {
      const error = new Error('Teacher not found');
      error.statusCode = 404;
      throw error;
    }
    if (!subjectRows.length) {
      const error = new Error('Subject not found in this school');
      error.statusCode = 404;
      throw error;
    }
    await connection.execute(
      'INSERT IGNORE INTO teacher_subjects (teacher_id, subject_id) VALUES (?, ?)',
      [teacherId, subjectId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getTeacherById({ schoolId, teacherId });
};

const assignClass = async ({ schoolId, teacherId, classId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [[teacherRows], [classRows]] = await Promise.all([
      connection.execute(
        'SELECT id FROM teachers WHERE id = ? AND school_id = ? AND soft_delete = FALSE LIMIT 1',
        [teacherId, schoolId]
      ),
      connection.execute(
        'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [classId, schoolId]
      ),
    ]);
    if (!teacherRows.length) {
      const error = new Error('Teacher not found');
      error.statusCode = 404;
      throw error;
    }
    if (!classRows.length) {
      const error = new Error('Class not found in this school');
      error.statusCode = 404;
      throw error;
    }
    await connection.execute(
      'INSERT IGNORE INTO teacher_classes (teacher_id, class_id) VALUES (?, ?)',
      [teacherId, classId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getTeacherById({ schoolId, teacherId });
};

const makeClassTeacher = async ({ schoolId, teacherId, classId, adminId }) =>
  updateTeacher({
    schoolId,
    teacherId,
    adminId,
    data: { classTeacherOf: classId, isClassTeacher: true },
  });

const createTeacher = async ({ schoolId, adminId, data }) => {
  if (!data.name || !data.email || !data.password) {
    const error = new Error('Name, email, and password are required');
    error.statusCode = 400;
    throw error;
  }
  const pool = getMysqlPool();
  const connection = await pool.getConnection();
  const id = crypto.randomBytes(12).toString('hex');
  try {
    await connection.beginTransaction();
    const [[schoolRows], [classRows], [subjectRows], [existingRows]] = await Promise.all([
      connection.execute('SELECT code, name FROM schools WHERE id = ? LIMIT 1', [schoolId]),
      connection.execute('SELECT COUNT(*) AS total FROM classes WHERE school_id = ?', [schoolId]),
      connection.execute('SELECT COUNT(*) AS total FROM subjects WHERE school_id = ?', [schoolId]),
      connection.execute(
        'SELECT id FROM teachers WHERE school_id = ? AND LOWER(email) = LOWER(?) LIMIT 1',
        [schoolId, data.email]
      ),
    ]);
    if (Number(classRows[0]?.total || 0) === 0 || Number(subjectRows[0]?.total || 0) === 0) {
      const error = new Error('Teacher cannot be added until classes and subjects are configured');
      error.statusCode = 400;
      throw error;
    }
    if (existingRows.length > 0) {
      const error = new Error('Teacher already exists');
      error.statusCode = 400;
      throw error;
    }
    if (!schoolRows.length) {
      const error = new Error('School not found');
      error.statusCode = 404;
      throw error;
    }

    let classTeacherOf = data.classTeacherOf || null;
    if (!classTeacherOf && data.isClassTeacher && data.classTeacherStandard && data.classTeacherDivision) {
      const [teacherClasses] = await connection.execute(
        `SELECT id FROM classes WHERE school_id = ? AND standard = ? AND division = ? LIMIT 1`,
        [schoolId, String(data.classTeacherStandard).trim(), String(data.classTeacherDivision).trim()]
      );
      if (teacherClasses.length === 0) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      classTeacherOf = teacherClasses[0].id;
    }
    if (classTeacherOf) {
      const [teacherClasses] = await connection.execute(
        'SELECT id FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [classTeacherOf, schoolId]
      );
      if (teacherClasses.length === 0) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
    }

    const valuesByColumn = {
      school_id: schoolId,
      school_code: schoolRows[0].code || '',
      school_name: schoolRows[0].name || '',
      name: data.name,
      email: data.email.trim().toLowerCase(),
      password: data.password,
      phone: data.phone || null,
      role: 'teacher',
      teacher_id: data.teacherId || `TCH${crypto.randomInt(100000, 1000000)}`,
      employee_id: data.employeeId || null,
      staff_code: data.staffCode || null,
      gender: data.gender || 'Male',
      nationality: data.nationality || 'Indian',
      marital_status: data.maritalStatus || 'Single',
      country: data.country || 'India',
      employment_type: data.employmentType || 'Full-Time',
      experience: data.experience || 0,
      employee_status: data.employeeStatus || 'Active',
      salary_details: JSON.stringify(data.salaryDetails || {}),
      is_class_teacher: Boolean(data.isClassTeacher),
      class_teacher_of: classTeacherOf,
      documents: JSON.stringify(data.documents || {}),
      account_status: data.accountStatus || 'Active',
      created_by: adminId || null,
      created_by_model: 'User',
      created_at: new Date(),
      updated_at: new Date(),
    };
    for (const [field, column] of Object.entries(fieldColumns)) {
      if (data[field] !== undefined && data[field] !== null) {
        const value = data[field];
        valuesByColumn[column] = ['salary_details', 'documents'].includes(column)
          ? JSON.stringify(value)
          : value === '' ? null : value;
      }
    }
    valuesByColumn.id = id;
    const columns = Object.keys(valuesByColumn);
    await connection.execute(
      `INSERT INTO teachers (${columns.map((column) => `\`${column}\``).join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})`,
      columns.map((column) => valuesByColumn[column])
    );

    for (const qualification of data.qualifications || []) {
      if (!qualification.university) continue;
      await connection.execute(
        `INSERT INTO teacher_qualifications (teacher_id, degree, university, year, percentage_cgpa)
         VALUES (?, ?, ?, ?, ?)`,
        [
          id,
          qualification.degree || null,
          qualification.university,
          qualification.year || null,
          qualification.percentageCGPA || null,
        ]
      );
    }

    for (const subjectId of data.subjectIds || []) {
      const [subjectRowsForSchool] = await connection.execute(
        'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
        [subjectId, schoolId]
      );
      if (!subjectRowsForSchool.length) {
        const error = new Error('A selected subject was not found in this school');
        error.statusCode = 400;
        throw error;
      }
      await connection.execute(
        'INSERT IGNORE INTO teacher_subjects (teacher_id, subject_id) VALUES (?, ?)',
        [id, subjectId]
      );
    }

    if (classTeacherOf) {
      await connection.execute(
        'UPDATE classes SET class_teacher_id = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND school_id = ?',
        [id, classTeacherOf, schoolId]
      );
    }

    if (Array.isArray(data.assignedSubjectStandards)) {
      for (const assignment of data.assignedSubjectStandards) {
        const [subjects] = await connection.execute(
          'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
          [assignment.subjectId, schoolId]
        );
        if (!subjects.length) continue;
        for (const standard of assignment.standards || []) {
          await connection.execute(
            `INSERT INTO teacher_assigned_standards (teacher_id, subject_id, standard)
             VALUES (?, ?, ?)`,
            [id, assignment.subjectId, String(standard).trim()]
          );
        }
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      error.statusCode = 400;
      error.message = 'Teacher email or employee ID already exists';
    }
    throw error;
  } finally {
    connection.release();
  }

  const [rows] = await pool.execute(
    'SELECT * FROM teachers WHERE id = ? AND school_id = ? LIMIT 1',
    [id, schoolId]
  );
  const [teacher] = await loadTeacherDetails(rows);
  return teacher || null;
};

module.exports = {
  assignClass,
  assignSubject,
  createTeacher,
  deleteTeacher,
  getTeacherById,
  listTeachers,
  makeClassTeacher,
  updateTeacher,
};
