const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

const fieldColumns = {
  name: 'name',
  email: 'email',
  password: 'password',
  phone: 'phone',
  isActive: 'is_active',
  studentId: 'student_id',
  admissionNumber: 'admission_number',
  rollNumber: 'roll_number',
  firstName: 'first_name',
  middleName: 'middle_name',
  lastName: 'last_name',
  fullName: 'full_name',
  gender: 'gender',
  dateOfBirth: 'date_of_birth',
  bloodGroup: 'blood_group',
  photo: 'photo',
  aadhaarNumber: 'aadhaar_number',
  nationality: 'nationality',
  religion: 'religion',
  casteCategory: 'caste_category',
  mobileNumber: 'mobile_number',
  alternateMobileNumber: 'alternate_mobile_number',
  currentAddress: 'current_address',
  permanentAddress: 'permanent_address',
  city: 'city',
  state: 'state',
  country: 'country',
  pinCode: 'pin_code',
  father: 'father',
  mother: 'mother',
  guardian: 'guardian',
  classId: 'class_id',
  division: 'division',
  house: 'house',
  academicYear: 'academic_year',
  admissionDate: 'admission_date',
  previousSchool: 'previous_school',
  studentStatus: 'student_status',
  medium: 'medium',
  emergencyContact: 'emergency_contact',
  allergies: 'allergies',
  medicalConditions: 'medical_conditions',
  disability: 'disability',
  doctorName: 'doctor_name',
  medicalNotes: 'medical_notes',
  usesSchoolBus: 'uses_school_bus',
  busRoute: 'bus_route',
  busStop: 'bus_stop',
  busNumber: 'bus_number',
  driverName: 'driver_name',
  driverContact: 'driver_contact',
  libraryCardNumber: 'library_card_number',
  booksIssued: 'books_issued',
  issueDate: 'issue_date',
  returnDate: 'return_date',
  fine: 'fine',
  bookStatus: 'book_status',
  username: 'username',
  accountStatus: 'account_status',
  documents: 'documents',
  attendancePercentage: 'attendance_percentage',
};

const jsonColumns = new Set([
  'father',
  'mother',
  'guardian',
  'emergency_contact',
  'documents',
]);

const mapRow = (row) => {
  const mapped = {};
  for (const [column, value] of Object.entries(row)) {
    if (['password', 'password_reset_token', 'password_reset_expires'].includes(column)) continue;
    const field = column.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    if (column === 'id') {
      mapped._id = value;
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
  return mapped;
};

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const listStudents = async ({ schoolId, classId, page, limit, search, user }) => {
  const safePage = positiveInt(page, 1);
  const safeLimit = positiveInt(limit, 10);
  const offset = (safePage - 1) * safeLimit;
  const params = [schoolId];
  let where = 'students.school_id = ?';
  if (classId) {
    where += ' AND students.class_id = ?';
    params.push(classId);
  }
  if (search) {
    where += ` AND (LOWER(students.name) LIKE LOWER(?) OR LOWER(students.email) LIKE LOWER(?)
      OR LOWER(students.roll_number) LIKE LOWER(?))`;
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (user.role === 'teacher') {
    const [teacherRows] = await getMysqlPool().execute(
      'SELECT class_teacher_of FROM teachers WHERE id = ? AND school_id = ? AND is_active = TRUE LIMIT 1',
      [user.userId, schoolId]
    );
    if (teacherRows.length === 0) {
      const error = new Error('Teacher profile not found');
      error.statusCode = 404;
      throw error;
    }
    const [classRows] = await getMysqlPool().execute(
      `SELECT class_id FROM teacher_classes WHERE teacher_id = ?
       UNION SELECT ? AS class_id WHERE ? IS NOT NULL`,
      [user.userId, teacherRows[0].class_teacher_of, teacherRows[0].class_teacher_of]
    );
    const allowedClassIds = classRows.map((row) => row.class_id);
    if (classId && !allowedClassIds.includes(classId)) {
      const error = new Error('Access denied. You do not teach this class.');
      error.statusCode = 403;
      throw error;
    }
    if (allowedClassIds.length === 0) {
      return { students: [], pagination: { total: 0, pages: 0, currentPage: safePage } };
    }
    where += ` AND students.class_id IN (${allowedClassIds.map(() => '?').join(', ')})`;
    params.push(...allowedClassIds);
  }

  const pool = getMysqlPool();
  const [rows] = await pool.execute(
    `SELECT students.*, classes.standard AS class_standard, classes.division AS class_division
     FROM students LEFT JOIN classes ON classes.id = students.class_id
       AND classes.school_id = students.school_id
     WHERE ${where}
     ORDER BY students.last_name, students.first_name
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, offset]
  );
  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM students WHERE ${where}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);
  return {
    students: rows.map((row) => {
      const student = mapRow(row);
      student.classId = row.class_id
        ? {
            _id: row.class_id,
            standard: row.class_standard,
            division: row.class_division,
          }
        : null;
      return student;
    }),
    pagination: { total, pages: Math.ceil(total / safeLimit), currentPage: safePage },
  };
};

const getStudentById = async ({ schoolId, studentId }) => {
  const [rows] = await getMysqlPool().execute(
    `SELECT students.*, classes.standard AS class_standard, classes.division AS class_division
     FROM students LEFT JOIN classes ON classes.id = students.class_id
       AND classes.school_id = students.school_id
     WHERE students.id = ? AND students.school_id = ? LIMIT 1`,
    [studentId, schoolId]
  );
  if (rows.length === 0) return null;
  const student = mapRow(rows[0]);
  student.classId = rows[0].class_id
    ? {
        _id: rows[0].class_id,
        standard: rows[0].class_standard,
        division: rows[0].class_division,
      }
    : null;
  return student;
};

const updateStudent = async ({ schoolId, studentId, data }) => {
  const pool = getMysqlPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [studentRows] = await connection.execute(
      'SELECT class_id FROM students WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [studentId, schoolId]
    );
    if (!studentRows.length) {
      await connection.rollback();
      return null;
    }

    let classId = data.classId === undefined ? studentRows[0].class_id : data.classId || null;
    let division = data.division;
    if (data.classStandard && data.classDivision) {
      const [classes] = await connection.execute(
        'SELECT id, division FROM classes WHERE school_id = ? AND standard = ? AND division = ? LIMIT 1',
        [schoolId, String(data.classStandard).trim(), String(data.classDivision).trim()]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      classId = classes[0].id;
      division = data.classDivision;
    } else if (classId) {
      const [classes] = await connection.execute(
        'SELECT id, division FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [classId, schoolId]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      division = division || classes[0].division;
    }

    const [schoolRows] = await connection.execute(
      'SELECT code, name FROM schools WHERE id = ? LIMIT 1',
      [schoolId]
    );
    const updatedData = {
      ...data,
      classId,
      division: division === undefined ? null : division,
      ...(schoolRows[0] ? {
        schoolCode: schoolRows[0].code || '',
        schoolName: schoolRows[0].name || '',
      } : {}),
    };
    const updates = [];
    const values = [];
    for (const [field, column] of Object.entries(fieldColumns)) {
      if (updatedData[field] === undefined || field === 'classStandard') continue;
      const value = updatedData[field];
      updates.push(`\`${column}\` = ?`);
      values.push(jsonColumns.has(column)
        ? (value === null ? null : JSON.stringify(value))
        : value === '' ? null : value);
    }
    if (updates.length) {
      await connection.execute(
        `UPDATE students SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ? AND school_id = ?`,
        [...values, studentId, schoolId]
      );
    }
    if (studentRows[0].class_id !== classId) {
      if (studentRows[0].class_id) {
        await connection.execute(
          'UPDATE classes SET student_count = GREATEST(student_count - 1, 0) WHERE id = ? AND school_id = ?',
          [studentRows[0].class_id, schoolId]
        );
      }
      if (classId) {
        await connection.execute(
          'UPDATE classes SET student_count = student_count + 1 WHERE id = ? AND school_id = ?',
          [classId, schoolId]
        );
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      error.statusCode = 400;
      error.message = 'Student email or admission number already exists';
    }
    throw error;
  } finally {
    connection.release();
  }
  return getStudentById({ schoolId, studentId });
};

const promoteStudent = async ({ schoolId, studentId, classId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [studentRows] = await connection.execute(
      'SELECT class_id FROM students WHERE id = ? AND school_id = ? LIMIT 1 FOR UPDATE',
      [studentId, schoolId]
    );
    if (!studentRows.length) {
      await connection.rollback();
      return null;
    }
    const [classRows] = await connection.execute(
      'SELECT id, division FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
      [classId, schoolId]
    );
    if (!classRows.length) {
      const error = new Error('Selected class was not found in this school');
      error.statusCode = 404;
      throw error;
    }
    const previousClassId = studentRows[0].class_id;
    if (previousClassId !== classId) {
      if (previousClassId) {
        await connection.execute(
          'UPDATE classes SET student_count = GREATEST(student_count - 1, 0) WHERE id = ? AND school_id = ?',
          [previousClassId, schoolId]
        );
      }
      await connection.execute(
        `UPDATE classes SET student_count = student_count + 1
         WHERE id = ? AND school_id = ?`,
        [classId, schoolId]
      );
      await connection.execute(
        `UPDATE students SET class_id = ?, division = ?, updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ? AND school_id = ?`,
        [classId, classRows[0].division, studentId, schoolId]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getStudentById({ schoolId, studentId });
};

const deleteStudent = async ({ schoolId, studentId }) => {
  const connection = await getMysqlPool().getConnection();
  try {
    await connection.beginTransaction();
    const [studentRows] = await connection.execute(
      `SELECT students.*, classes.standard AS class_standard, classes.division AS class_division
       FROM students LEFT JOIN classes ON classes.id = students.class_id
         AND classes.school_id = students.school_id
       WHERE students.id = ? AND students.school_id = ? LIMIT 1 FOR UPDATE`,
      [studentId, schoolId]
    );
    if (!studentRows.length) {
      await connection.rollback();
      return null;
    }

    const student = mapRow(studentRows[0]);
    if (studentRows[0].class_id) {
      await connection.execute(
        'UPDATE classes SET student_count = GREATEST(student_count - 1, 0) WHERE id = ? AND school_id = ?',
        [studentRows[0].class_id, schoolId]
      );
    }

    const [feeRows] = await connection.execute(
      'SELECT id FROM student_fees WHERE school_id = ? AND student_id = ?',
      [schoolId, studentId]
    );
    if (feeRows.length) {
      const feeIds = feeRows.map((row) => row.id);
      await connection.execute(
        `DELETE FROM student_fee_installments WHERE student_fee_id IN (${feeIds.map(() => '?').join(', ')})`,
        feeIds
      );
    }
    const [attemptRows] = await connection.execute(
      'SELECT id FROM national_exam_attempts WHERE school_id = ? AND student_id = ?',
      [schoolId, studentId]
    );
    if (attemptRows.length) {
      const attemptIds = attemptRows.map((row) => row.id);
      await connection.execute(
        `DELETE FROM national_exam_attempt_answers WHERE attempt_id IN (${attemptIds.map(() => '?').join(', ')})`,
        attemptIds
      );
      await connection.execute(
        `DELETE FROM national_exam_attempts WHERE school_id = ? AND student_id = ?`,
        [schoolId, studentId]
      );
    }
    await connection.execute('DELETE FROM family_children WHERE student_id = ?', [studentId]);
    await connection.execute('DELETE FROM student_fees WHERE school_id = ? AND student_id = ?', [schoolId, studentId]);
    await connection.execute('DELETE FROM homework_submissions WHERE student_id = ?', [studentId]);
    await connection.execute('DELETE FROM student_subjects WHERE student_id = ?', [studentId]);
    await connection.execute('DELETE FROM marks WHERE school_id = ? AND student_id = ?', [schoolId, studentId]);
    await connection.execute('DELETE FROM attendance WHERE school_id = ? AND student_id = ?', [schoolId, studentId]);
    await connection.execute('DELETE FROM students WHERE id = ? AND school_id = ?', [studentId, schoolId]);
    await connection.commit();
    return student;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const createStudent = async ({ schoolId, data }) => {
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
    const [[schoolRows], [classRows], [subjectCountRows], [existingRows]] = await Promise.all([
      connection.execute('SELECT code, name FROM schools WHERE id = ? LIMIT 1', [schoolId]),
      connection.execute('SELECT COUNT(*) AS total FROM classes WHERE school_id = ?', [schoolId]),
      connection.execute('SELECT COUNT(*) AS total FROM subjects WHERE school_id = ?', [schoolId]),
      connection.execute(
        'SELECT id FROM students WHERE school_id = ? AND LOWER(email) = LOWER(?) LIMIT 1',
        [schoolId, data.email]
      ),
    ]);
    if (Number(classRows[0]?.total || 0) === 0 || Number(subjectCountRows[0]?.total || 0) === 0) {
      const error = new Error('Student and teacher cannot be added unless classes and subjects are configured');
      error.statusCode = 400;
      throw error;
    }
    if (existingRows.length > 0) {
      const error = new Error('Student already exists');
      error.statusCode = 400;
      throw error;
    }
    if (!schoolRows.length) {
      const error = new Error('School not found');
      error.statusCode = 404;
      throw error;
    }

    let classId = data.classId || null;
    let division = data.division || null;
    if (data.classStandard && data.classDivision) {
      const [classes] = await connection.execute(
        `SELECT id FROM classes
         WHERE school_id = ? AND standard = ? AND division = ? LIMIT 1`,
        [schoolId, String(data.classStandard).trim(), String(data.classDivision).trim()]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      classId = classes[0].id;
      division = data.classDivision;
    } else if (classId) {
      const [classes] = await connection.execute(
        'SELECT id, division FROM classes WHERE id = ? AND school_id = ? LIMIT 1',
        [classId, schoolId]
      );
      if (!classes.length) {
        const error = new Error('Selected class was not found in this school');
        error.statusCode = 404;
        throw error;
      }
      division = division || classes[0].division;
    }

    const valuesByColumn = {
      id,
      school_id: schoolId,
      school_code: schoolRows[0].code || '',
      school_name: schoolRows[0].name || '',
      name: data.name,
      email: data.email.trim().toLowerCase(),
      password: data.password,
      phone: data.phone || null,
      role: 'student',
      is_active: true,
      student_id: data.studentId || `STD${crypto.randomInt(100000, 1000000)}`,
      first_name: data.firstName || '',
      middle_name: data.middleName || '',
      last_name: data.lastName || '',
      full_name: data.fullName || data.name,
      gender: data.gender || 'Male',
      nationality: data.nationality || 'Indian',
      country: data.country || 'India',
      class_id: classId,
      division,
      academic_year: data.academicYear || '',
      admission_date: data.admissionDate || new Date(),
      previous_school: data.previousSchool || 'Fresh',
      student_status: data.studentStatus || 'Active',
      medium: data.medium || 'English',
      allergies: data.allergies || '',
      medical_conditions: data.medicalConditions || '',
      disability: data.disability || '',
      medical_notes: data.medicalNotes || '',
      documents: JSON.stringify(data.documents || {}),
      account_status: data.accountStatus || 'Active',
      created_at: new Date(),
      updated_at: new Date(),
    };
    valuesByColumn.admission_number = data.admissionNumber || data.registrationNumber || null;
    for (const [field, column] of Object.entries(fieldColumns)) {
      if (data[field] !== undefined && data[field] !== null) {
        const value = data[field];
        valuesByColumn[column] = jsonColumns.has(column)
          ? JSON.stringify(value)
          : value === '' ? null : value;
      }
    }
    valuesByColumn.class_id = classId;
    valuesByColumn.division = division;

    const columns = Object.keys(valuesByColumn);
    await connection.execute(
      `INSERT INTO students (${columns.map((column) => `\`${column}\``).join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})`,
      columns.map((column) => valuesByColumn[column])
    );

    const subjectIds = Array.isArray(data.subjectsEnrolled) ? data.subjectsEnrolled : [];
    for (const subjectId of subjectIds) {
      const [subjects] = await connection.execute(
        'SELECT id FROM subjects WHERE id = ? AND school_id = ? LIMIT 1',
        [subjectId, schoolId]
      );
      if (!subjects.length) {
        const error = new Error('A selected subject was not found in this school');
        error.statusCode = 400;
        throw error;
      }
      await connection.execute(
        'INSERT IGNORE INTO student_subjects (student_id, subject_id) VALUES (?, ?)',
        [id, subjectId]
      );
    }

    if (classId) {
      await connection.execute(
        'UPDATE classes SET student_count = student_count + 1 WHERE id = ? AND school_id = ?',
        [classId, schoolId]
      );
      const [feeRows] = await connection.execute(
        `SELECT id FROM fee_structures WHERE school_id = ?
         AND standard = (SELECT standard FROM classes WHERE id = ? AND school_id = ?)
         LIMIT 1`,
        [schoolId, classId, schoolId]
      );
      if (feeRows.length) {
        await connection.execute(
          `INSERT INTO student_fees (id, school_id, student_id, class_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
          [crypto.randomBytes(12).toString('hex'), schoolId, id, classId]
        );
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      error.statusCode = 400;
      error.message = 'Student email or admission number already exists';
    }
    throw error;
  } finally {
    connection.release();
  }

  const [rows] = await pool.execute(
    `SELECT students.*, classes.standard AS class_standard, classes.division AS class_division
     FROM students LEFT JOIN classes ON classes.id = students.class_id
       AND classes.school_id = students.school_id
     WHERE students.id = ? AND students.school_id = ? LIMIT 1`,
    [id, schoolId]
  );
  const student = rows[0] ? mapRow(rows[0]) : null;
  if (student && student.classId) {
    student.classId = {
      _id: rows[0].class_id,
      standard: rows[0].class_standard,
      division: rows[0].class_division,
    };
  }
  return student;
};

module.exports = {
  createStudent,
  deleteStudent,
  getStudentById,
  listStudents,
  promoteStudent,
  updateStudent,
};
