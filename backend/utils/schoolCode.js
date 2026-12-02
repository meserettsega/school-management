const School = require('../models/School');

const normalizeSchoolCode = (code) =>
  typeof code === 'string' ? code.trim().toUpperCase() : code;

const findSchoolByCode = async (code) => {
  const normalizedCode = normalizeSchoolCode(code);
  if (!normalizedCode) return null;

  if (process.env.DB_ENGINE === 'mysql') {
    const { getMysqlPool } = require('../config/mysqlDatabase');
    const [rows] = await getMysqlPool().execute(
      'SELECT * FROM schools WHERE code = ? LIMIT 1',
      [normalizedCode]
    );
    if (rows.length === 0) return null;
    const school = rows[0];
    return {
      _id: school.id,
      name: school.name,
      code: school.code,
      adminId: school.admin_id,
      email: school.email,
      phone: school.phone,
      address: typeof school.address === 'string' ? JSON.parse(school.address) : school.address,
      logo: school.logo,
      website: school.website,
      principalName: school.principal_name,
      principalEmail: school.principal_email,
      studentCount: school.student_count,
      teacherCount: school.teacher_count,
      classCount: school.class_count,
      isActive: Boolean(school.is_active),
      createdAt: school.created_at,
      updatedAt: school.updated_at,
    };
  }

  const escapedCode = normalizedCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return School.findOne({ code: new RegExp(`^${escapedCode}$`, 'i') });
};

module.exports = { findSchoolByCode, normalizeSchoolCode };
