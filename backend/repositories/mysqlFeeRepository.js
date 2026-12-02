const crypto = require('crypto');
const { getMysqlPool } = require('../config/mysqlDatabase');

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

const mapStructure = (row) => row ? ({
  _id: row.structure_id,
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
  createdAt: row.structure_created_at,
  updatedAt: row.structure_updated_at,
}) : null;

const getFeeStructure = async ({ schoolId, standard }) => {
  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM fee_structures WHERE school_id = ? AND standard = ? LIMIT 1',
    [schoolId, standard]
  );
  const row = rows[0];
  return row ? {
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
  } : null;
};

const mapFee = (row, installments) => ({
  _id: row.id,
  schoolId: row.school_id,
  studentId: row.student_name ? {
    _id: row.student_id,
    name: row.student_name,
    email: row.student_email,
    rollNumber: row.roll_number,
  } : row.student_id,
  classId: row.standard !== null && row.standard !== undefined ? {
    _id: row.class_id,
    standard: row.standard,
    division: row.division,
  } : row.class_id,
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
});

const feeSelect = `SELECT sf.*, s.name AS student_name, s.email AS student_email,
                          s.roll_number, c.standard, c.division,
                          fs.id AS structure_id, fs.total_amount, fs.total_months,
                          fs.total_installments, fs.academic_year, fs.q1_amount,
                          fs.q2_amount, fs.q3_amount, fs.q4_amount,
                          fs.created_at AS structure_created_at,
                          fs.updated_at AS structure_updated_at
                   FROM student_fees sf
                   LEFT JOIN students s ON s.id = sf.student_id
                   LEFT JOIN classes c ON c.id = sf.class_id
                   LEFT JOIN fee_structures fs
                     ON fs.school_id = sf.school_id AND fs.standard = c.standard`;

const loadFeeBy = async (executor, whereClause, params) => {
  const [rows] = await executor.execute(
    `${feeSelect} WHERE ${whereClause} LIMIT 1`,
    params
  );
  if (rows.length === 0) return null;

  const row = rows[0];
  const [installments] = await executor.execute(
    `SELECT installment_number, paid_date FROM student_fee_installments
     WHERE student_fee_id = ? ORDER BY installment_number`,
    [row.id]
  );
  return {
    fee: mapFee(row, installments),
    structure: mapStructure(row),
  };
};

const setFeeStructure = async ({
  schoolId,
  standard,
  totalAmount,
  totalMonths,
  totalInstallments,
  academicYear,
  installmentAmount,
}) => {
  const id = createId();

  await withTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO fee_structures
         (id, school_id, standard, total_amount, total_months, total_installments,
          academic_year, q1_amount, q2_amount, q3_amount, q4_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         total_amount = VALUES(total_amount),
         total_months = VALUES(total_months),
         total_installments = VALUES(total_installments),
         academic_year = VALUES(academic_year),
         q1_amount = VALUES(q1_amount),
         q2_amount = VALUES(q2_amount),
         q3_amount = VALUES(q3_amount),
         q4_amount = VALUES(q4_amount),
         updated_at = CURRENT_TIMESTAMP(3)`,
      [
        id,
        schoolId,
        standard,
        totalAmount,
        totalMonths,
        totalInstallments,
        academicYear,
        installmentAmount,
        installmentAmount,
        installmentAmount,
        installmentAmount,
      ]
    );

    const [students] = await connection.execute(
      `SELECT s.id AS student_id, s.class_id
       FROM students s
       INNER JOIN classes c ON c.id = s.class_id
       WHERE s.school_id = ? AND c.school_id = ? AND c.standard = ?`,
      [schoolId, schoolId, standard]
    );
    for (const student of students) {
      await connection.execute(
        `INSERT IGNORE INTO student_fees (id, school_id, student_id, class_id)
         VALUES (?, ?, ?, ?)`,
        [createId(), schoolId, student.student_id, student.class_id]
      );
    }
  });

  const [rows] = await getMysqlPool().execute(
    'SELECT * FROM fee_structures WHERE school_id = ? AND standard = ? LIMIT 1',
    [schoolId, standard]
  );
  return rows[0] ? {
    _id: rows[0].id,
    schoolId: rows[0].school_id,
    standard: rows[0].standard,
    totalAmount: Number(rows[0].total_amount),
    totalMonths: rows[0].total_months,
    totalInstallments: rows[0].total_installments,
    academicYear: rows[0].academic_year,
    q1Amount: Number(rows[0].q1_amount),
    q2Amount: Number(rows[0].q2_amount),
    q3Amount: Number(rows[0].q3_amount),
    q4Amount: Number(rows[0].q4_amount),
    createdAt: rows[0].created_at,
    updatedAt: rows[0].updated_at,
  } : null;
};

const deleteFeeStructure = async ({ schoolId, standard }) => withTransaction(async (connection) => {
  const [fees] = await connection.execute(
    `SELECT sf.id
     FROM student_fees sf
     INNER JOIN classes c ON c.id = sf.class_id
     WHERE sf.school_id = ? AND c.school_id = ? AND c.standard = ?`,
    [schoolId, schoolId, standard]
  );

  if (fees.length > 0) {
    const feeIds = fees.map((fee) => fee.id);
    const placeholders = feeIds.map(() => '?').join(', ');
    await connection.execute(
      `DELETE FROM student_fee_installments WHERE student_fee_id IN (${placeholders})`,
      feeIds
    );
    await connection.execute(
      `DELETE FROM student_fees WHERE id IN (${placeholders})`,
      feeIds
    );
  }

  await connection.execute(
    'DELETE FROM fee_structures WHERE school_id = ? AND standard = ?',
    [schoolId, standard]
  );
});

const parseInstallment = (quarter) => {
  if (typeof quarter === 'number' && Number.isInteger(quarter) && quarter > 0) {
    return { installmentNumber: quarter };
  }
  if (typeof quarter !== 'string') return null;
  const match = quarter.match(/\d+/);
  if (match) {
    const installmentNumber = Number.parseInt(match[0], 10);
    return installmentNumber > 0 ? { installmentNumber } : null;
  }
  const statusMatch = quarter.toLowerCase().match(/^q([1-4])$/);
  return statusMatch
    ? { installmentNumber: Number.parseInt(statusMatch[1], 10) }
    : null;
};

const updateInstallment = async ({ schoolId, feeId, studentId, quarter, action }) => {
  const parsed = parseInstallment(quarter);
  if (!parsed) throw httpError(400, 'A valid installment number or quarter is required');

  const result = await withTransaction(async (connection) => {
    const ownerColumn = studentId ? 'student_id' : 'id';
    const ownerId = studentId || feeId;
    const [fees] = await connection.execute(
      `SELECT id FROM student_fees
       WHERE school_id = ? AND ${ownerColumn} = ? LIMIT 1 FOR UPDATE`,
      [schoolId, ownerId]
    );
    if (fees.length === 0) {
      throw httpError(404, studentId
        ? 'Student fee tracker record not found'
        : 'Student fee record not found');
    }

    const id = fees[0].id;
    const [existing] = await connection.execute(
      `SELECT installment_number FROM student_fee_installments
       WHERE student_fee_id = ? AND installment_number = ? LIMIT 1 FOR UPDATE`,
      [id, parsed.installmentNumber]
    );
    const paid = action === 'pay' || (action === 'toggle' && existing.length === 0);

    if (paid && existing.length === 0) {
      await connection.execute(
        `INSERT INTO student_fee_installments (student_fee_id, installment_number, paid_date)
         VALUES (?, ?, CURRENT_TIMESTAMP(3))`,
        [id, parsed.installmentNumber]
      );
    } else if (!paid && existing.length > 0) {
      await connection.execute(
        `DELETE FROM student_fee_installments
         WHERE student_fee_id = ? AND installment_number = ?`,
        [id, parsed.installmentNumber]
      );
    }

    if (parsed.installmentNumber <= 4) {
      const quarter = `q${parsed.installmentNumber}`;
      await connection.execute(
        `UPDATE student_fees SET ${quarter}_status = ?, ${quarter}_paid_date = ?,
         updated_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND school_id = ?`,
        [
          paid ? 'Paid' : 'Pending',
          paid ? new Date() : null,
          id,
          schoolId,
        ]
      );
    }
    return id;
  });

  return loadFeeBy(getMysqlPool(), 'sf.id = ? AND sf.school_id = ?', [result, schoolId]);
};

const getStudentOwnFee = async ({ schoolId, studentId }) => {
  let result = await getStudentFeeReadOnly({ schoolId, studentId });
  if (result) return result;

  const [students] = await getMysqlPool().execute(
    `SELECT s.id, s.class_id, c.standard
     FROM students s
     INNER JOIN classes c ON c.id = s.class_id
     WHERE s.id = ? AND s.school_id = ? AND c.school_id = ? LIMIT 1`,
    [studentId, schoolId, schoolId]
  );
  if (students.length === 0) return null;

  const [structures] = await getMysqlPool().execute(
    'SELECT id FROM fee_structures WHERE school_id = ? AND standard = ? LIMIT 1',
    [schoolId, students[0].standard]
  );
  if (structures.length === 0) return null;

  await getMysqlPool().execute(
    `INSERT IGNORE INTO student_fees (id, school_id, student_id, class_id)
     VALUES (?, ?, ?, ?)`,
    [createId(), schoolId, studentId, students[0].class_id]
  );
  result = await getStudentFeeReadOnly({ schoolId, studentId });
  return result;
};

const getStudentFeeReadOnly = async ({ schoolId, studentId }) =>
  loadFeeBy(
    getMysqlPool(),
    'sf.student_id = ? AND sf.school_id = ?',
    [studentId, schoolId]
  );

const payFullFee = async ({ schoolId, studentId }) => {
  const result = await withTransaction(async (connection) => {
    const [fees] = await connection.execute(
      `SELECT sf.id, c.standard
       FROM student_fees sf
       INNER JOIN classes c ON c.id = sf.class_id
       WHERE sf.student_id = ? AND sf.school_id = ? LIMIT 1 FOR UPDATE`,
      [studentId, schoolId]
    );
    if (fees.length === 0) {
      throw httpError(404, 'Student fee tracker record not found');
    }

    const fee = fees[0];
    const [structures] = await connection.execute(
      'SELECT total_installments FROM fee_structures WHERE school_id = ? AND standard = ? LIMIT 1',
      [schoolId, fee.standard]
    );
    const totalInstallments = structures[0]?.total_installments || 4;
    for (let installmentNumber = 1; installmentNumber <= totalInstallments; installmentNumber += 1) {
      await connection.execute(
        `INSERT IGNORE INTO student_fee_installments
           (student_fee_id, installment_number, paid_date)
         VALUES (?, ?, CURRENT_TIMESTAMP(3))`,
        [fee.id, installmentNumber]
      );
    }

    const quarterAssignments = [];
    for (let quarter = 1; quarter <= Math.min(totalInstallments, 4); quarter += 1) {
      quarterAssignments.push(`q${quarter}_status = 'Paid'`);
      quarterAssignments.push(`q${quarter}_paid_date = CURRENT_TIMESTAMP(3)`);
    }
    await connection.execute(
      `UPDATE student_fees
       SET ${quarterAssignments.length > 0 ? `${quarterAssignments.join(', ')}, ` : ''}
           updated_at = CURRENT_TIMESTAMP(3)
       WHERE id = ? AND school_id = ?`,
      [fee.id, schoolId]
    );
    return fee.id;
  });

  return loadFeeBy(getMysqlPool(), 'sf.id = ? AND sf.school_id = ?', [result, schoolId]);
};

module.exports = {
  deleteFeeStructure,
  getFeeStructure,
  getStudentFeeReadOnly,
  getStudentOwnFee,
  payFullFee,
  setFeeStructure,
  updateInstallment,
};
