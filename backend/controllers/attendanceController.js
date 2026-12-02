const Attendance = require('../models/Attendance');
const Student = require('../models/Student');
const Teacher = require('../models/Teacher');
const Timetable = require('../models/Timetable');
const Subject = require('../models/Subject');
const Marks = require('../models/Marks');
const StudentFee = require('../models/StudentFee');
const FeeStructure = require('../models/FeeStructure');

/* ─── Helpers ─────────────────────────────────────────────── */
const toHHMM = (d) => {
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
};
const timeToMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* ─── TEACHER: Get today's active/upcoming/locked periods ─── */
exports.getTeacherActivePeriods = async (req, res) => {
  try {
    if (process.env.DB_ENGINE === 'mysql') {
      const { getTeacherActivePeriods } = require('../repositories/mysqlAttendanceRepository');
      const now = new Date();
      const todayName = dayNames[now.getDay()];
      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const todayEnd = new Date(now);
      todayEnd.setHours(23, 59, 59, 999);
      const periods = await getTeacherActivePeriods({
        schoolId: req.user.schoolId,
        teacherId: req.user.userId,
        dayOfWeek: todayName,
        todayStart,
        todayEnd,
      });
      if (periods === null) return res.status(404).json({ message: 'Teacher not found' });
      const nowMin = timeToMinutes(toHHMM(now));
      for (const period of periods) {
        const startMin = timeToMinutes(period.startTime);
        const endMin = timeToMinutes(period.endTime);
        period.windowStatus = nowMin >= endMin
          ? 'locked'
          : nowMin >= startMin ? 'open' : 'upcoming';
      }
      return res.json({ periods, today: todayName });
    }

    const teacher = await Teacher.findById(req.user.userId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });

    const now = new Date();
    const todayName = dayNames[now.getDay()];
    const nowMin = timeToMinutes(toHHMM(now));

    // Find all timetables where this teacher has a slot today
    const timetables = await Timetable.find({
      schoolId: req.user.schoolId,
      dayOfWeek: todayName,
      isActive: true,
      'slots.teacherId': teacher._id,
    }).populate('classId', 'standard division');

    const periods = [];

    for (const tt of timetables) {
      for (const slot of tt.slots) {
        if (slot.isBreak) continue;
        const slotTeacherId = slot.teacherId?.toString?.() || slot.teacherId;
        if (slotTeacherId !== teacher._id.toString()) continue;

        const startMin = timeToMinutes(slot.startTime);
        const endMin = timeToMinutes(slot.endTime);

        let windowStatus = 'upcoming';
        if (nowMin >= startMin && nowMin < endMin) windowStatus = 'open';
        else if (nowMin >= endMin) windowStatus = 'locked';

        // Fetch subject info
        let subjectName = 'Unknown Subject';
        if (slot.subjectId) {
          const sub = await Subject.findById(slot.subjectId).select('name');
          if (sub) subjectName = sub.name;
        }

        // Count already marked students for this period
        const todayStart = new Date(now);
        todayStart.setHours(0, 0, 0, 0);
        const todayEnd = new Date(now);
        todayEnd.setHours(23, 59, 59, 999);

        const markedCount = await Attendance.countDocuments({
          schoolId: req.user.schoolId,
          classId: tt.classId._id,
          subjectId: slot.subjectId,
          date: { $gte: todayStart, $lte: todayEnd },
        });

        const totalStudents = await Student.countDocuments({
          schoolId: req.user.schoolId,
          classId: tt.classId._id,
        });

        periods.push({
          timetableId: tt._id,
          classId: tt.classId._id,
          classLabel: `${tt.classId.standard} (${tt.classId.division})`,
          standard: tt.classId.standard,
          division: tt.classId.division,
          subjectId: slot.subjectId,
          subjectName,
          startTime: slot.startTime,
          endTime: slot.endTime,
          windowStatus,
          markedCount,
          totalStudents,
        });
      }
    }

    // Sort by startTime
    periods.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));

    res.json({ periods, today: todayName });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── TEACHER: Get students for a period (to mark attendance) */
exports.getPeriodStudents = async (req, res) => {
  try {
    const { classId, subjectId, date } = req.query;
    if (!classId) return res.status(400).json({ message: 'classId required' });

    if (process.env.DB_ENGINE === 'mysql') {
      const { getPeriodStudents } = require('../repositories/mysqlAttendanceRepository');
      const result = await getPeriodStudents({
        schoolId: req.user.schoolId,
        classId,
        subjectId,
        date,
      });
      return res.json(result);
    }

    const students = await Student.find({
      schoolId: req.user.schoolId,
      classId,
    }).select('_id name rollNumber email').sort({ rollNumber: 1 });

    // Fetch existing attendance for this date/subject if any
    const queryDate = date ? new Date(date) : new Date();
    const dayStart = new Date(queryDate);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(queryDate);
    dayEnd.setHours(23, 59, 59, 999);

    const existingRecords = await Attendance.find({
      schoolId: req.user.schoolId,
      classId,
      subjectId: subjectId || null,
      date: { $gte: dayStart, $lte: dayEnd },
    });

    const existingMap = {};
    existingRecords.forEach(r => {
      existingMap[r.userId.toString()] = r.status;
    });

    res.json({
      students,
      existingMap,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── TEACHER: Mark period attendance (time-window enforced) ─ */
exports.markPeriodAttendance = async (req, res) => {
  try {
    const { classId, subjectId, date, startTime, endTime, attendanceData } = req.body;
    // attendanceData: [{ studentId, status }]

    if (!Array.isArray(attendanceData) || attendanceData.length === 0) {
      return res.status(400).json({ message: 'attendanceData array required' });
    }

    // Server-side time window check
    const now = new Date();
    const nowMin = timeToMinutes(toHHMM(now));
    const endMin = timeToMinutes(endTime);
    if (nowMin >= endMin) {
      return res.status(403).json({
        message: 'Attendance window has closed. Cannot mark or modify after period ends.',
      });
    }

    const markDate = date ? new Date(date) : new Date();
    markDate.setHours(0, 0, 0, 0);

    if (process.env.DB_ENGINE === 'mysql') {
      const { markPeriodAttendance } = require('../repositories/mysqlAttendanceRepository');
      const count = await markPeriodAttendance({
        schoolId: req.user.schoolId,
        teacherId: req.user.userId,
        data: { classId, subjectId, date: markDate, startTime, endTime, attendanceData },
      });
      return res.json({ message: 'Attendance saved', count });
    }

    const results = [];
    for (const entry of attendanceData) {
      const { studentId, status } = entry;
      const filter = {
        schoolId: req.user.schoolId,
        userId: studentId,
        classId,
        subjectId: subjectId || null,
        date: markDate,
      };
      const update = {
        status,
        teacherId: req.user.userId,
        periodStartTime: startTime,
        periodEndTime: endTime,
        markedBy: req.user.userId,
        markedByModel: 'Teacher',
      };
      const record = await Attendance.findOneAndUpdate(filter, update, {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      });
      results.push(record);
    }

    res.json({ message: 'Attendance saved', count: results.length });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── STUDENT: Get my attendance (subject-wise per day) ────── */
exports.getMyAttendance = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    if (process.env.DB_ENGINE === 'mysql') {
      const { getMyAttendance } = require('../repositories/mysqlAttendanceRepository');
      const result = await getMyAttendance({
        schoolId: req.user.schoolId,
        studentId: req.user.userId,
        startDate,
        endDate,
      });
      return res.json(result);
    }

    const student = await Student.findOne({
      _id: req.user.userId,
      schoolId: req.user.schoolId,
    });
    if (!student) return res.status(404).json({ message: 'Student not found' });

    let dateFilter = {};
    if (startDate && endDate) {
      dateFilter = {
        date: { $gte: new Date(startDate), $lte: new Date(endDate) },
      };
    }

    const records = await Attendance.find({
      schoolId: req.user.schoolId,
      userId: student._id,
      ...dateFilter,
    })
      .populate('subjectId', 'name code')
      .sort({ date: -1 });

    // Group by date
    const grouped = {};
    for (const r of records) {
      const dateKey = new Date(r.date).toISOString().split('T')[0];
      if (!grouped[dateKey]) grouped[dateKey] = [];
      grouped[dateKey].push({
        _id: r._id,
        subjectName: r.subjectId?.name || 'General',
        subjectCode: r.subjectId?.code || '',
        status: r.status,
        periodStartTime: r.periodStartTime,
        periodEndTime: r.periodEndTime,
      });
    }

    // Stats
    const total = records.length;
    const present = records.filter(r => r.status === 'Present').length;
    const absent = records.filter(r => r.status === 'Absent').length;
    const percentage = total > 0 ? ((present / total) * 100).toFixed(1) : '0.0';

    res.json({ grouped, stats: { total, present, absent, percentage } });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── ADMIN: Get full student profile (att + fees + marks) ─── */
exports.getAdminStudentProfile = async (req, res) => {
  try {
    const { studentId } = req.params;
    const { startDate, endDate } = req.query;

    if (process.env.DB_ENGINE === 'mysql') {
      const { getStudentById } = require('../repositories/mysqlStudentRepository');
      const attendanceRepository = require('../repositories/mysqlAttendanceRepository');
      const feeRepository = require('../repositories/mysqlFeeRepository');
      const { listStudentMarks } = require('../repositories/mysqlMarksRepository');
      const student = await getStudentById({ schoolId: req.user.schoolId, studentId });
      if (!student) return res.status(404).json({ message: 'Student not found' });

      const [attendance, feeResult, marks] = await Promise.all([
        attendanceRepository.listStudentAttendance({
          schoolId: req.user.schoolId,
          studentId,
          startDate,
          endDate,
        }),
        feeRepository.getStudentFeeReadOnly({ schoolId: req.user.schoolId, studentId }),
        listStudentMarks({ schoolId: req.user.schoolId, studentId }),
      ]);
      const attendanceGrouped = {};
      for (const record of attendance) {
        const dateKey = new Date(record.date).toISOString().split('T')[0];
        if (!attendanceGrouped[dateKey]) attendanceGrouped[dateKey] = [];
        attendanceGrouped[dateKey].push(record);
      }
      const structure = feeResult?.structure || (student.classId?.standard
        ? await feeRepository.getFeeStructure({
          schoolId: req.user.schoolId,
          standard: student.classId.standard,
        })
        : null);
      return res.json({
        student,
        attendance: { records: attendance, grouped: attendanceGrouped },
        fees: { structure, record: feeResult?.fee || null },
        marks,
      });
    }

    const student = await Student.findOne({ _id: studentId, schoolId: req.user.schoolId })
      .populate('classId', 'standard division');
    if (!student) return res.status(404).json({ message: 'Student not found' });

    // Attendance
    let attFilter = { schoolId: req.user.schoolId, userId: studentId };
    if (startDate && endDate) {
      attFilter.date = { $gte: new Date(startDate), $lte: new Date(endDate) };
    }
    const attendance = await Attendance.find(attFilter)
      .populate('subjectId', 'name code')
      .sort({ date: -1 });

    // Group attendance by date for display
    const attGrouped = {};
    for (const r of attendance) {
      const dk = new Date(r.date).toISOString().split('T')[0];
      if (!attGrouped[dk]) attGrouped[dk] = [];
      attGrouped[dk].push(r);
    }

    // Fees
    const feeStructure = await FeeStructure.findOne({
      schoolId: req.user.schoolId,
      standard: student.classId?.standard,
    });
    const studentFee = await StudentFee.findOne({
      studentId,
      schoolId: req.user.schoolId,
    });

    // Marks
    const marks = await Marks.find({ studentId, schoolId: req.user.schoolId })
      .populate('examId', 'name date')
      .populate('subjectId', 'name code')
      .sort({ createdAt: -1 });

    res.json({
      student,
      attendance: { records: attendance, grouped: attGrouped },
      fees: { structure: feeStructure, record: studentFee },
      marks,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── ADMIN: Override attendance record ─────────────────────── */
exports.adminUpdateAttendance = async (req, res) => {
  try {
    const { attendanceId } = req.params;
    const { status, remarks } = req.body;

    if (process.env.DB_ENGINE === 'mysql') {
      const { updateAttendance } = require('../repositories/mysqlAttendanceRepository');
      const record = await updateAttendance({
        schoolId: req.user.schoolId,
        attendanceId,
        status,
        remarks,
        userId: req.user.userId,
      });
      return res.json({ message: 'Attendance updated', record });
    }

    const record = await Attendance.findOneAndUpdate(
      { _id: attendanceId, schoolId: req.user.schoolId },
      {
        status,
        remarks,
        markedBy: req.user.userId,
        markedByModel: 'User',
      },
      { new: true }
    ).populate('subjectId', 'name');

    if (!record) return res.status(404).json({ message: 'Attendance record not found' });
    res.json({ message: 'Attendance updated', record });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── ADMIN: Create attendance override for a date/subject ─── */
exports.adminCreateAttendance = async (req, res) => {
  try {
    const { studentId, classId, subjectId, date, status, remarks } = req.body;

    const markDate = new Date(date);
    markDate.setHours(0, 0, 0, 0);

    if (process.env.DB_ENGINE === 'mysql') {
      const { saveSingleAttendance } = require('../repositories/mysqlAttendanceRepository');
      const record = await saveSingleAttendance({
        schoolId: req.user.schoolId,
        studentId,
        classId,
        subjectId,
        date: markDate,
        status,
        remarks,
        markedBy: req.user.userId,
        markedByModel: 'User',
      });
      return res.json({ message: 'Attendance saved', record });
    }

    const filter = {
      schoolId: req.user.schoolId,
      userId: studentId,
      date: markDate,
      subjectId: subjectId || null,
    };

    const record = await Attendance.findOneAndUpdate(
      filter,
      {
        ...filter,
        classId,
        status,
        remarks,
        markedBy: req.user.userId,
        markedByModel: 'User',
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).populate('subjectId', 'name');

    res.json({ message: 'Attendance saved', record });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── Legacy: Mark Attendance (kept for compatibility) ──────── */
exports.markAttendance = async (req, res) => {
  try {
    const { userId, date, status, remarks } = req.body;
    const markDate = new Date(date);
    markDate.setHours(0, 0, 0, 0);

    if (process.env.DB_ENGINE === 'mysql') {
      const { markLegacyAttendance } = require('../repositories/mysqlAttendanceRepository');
      const attendance = await markLegacyAttendance({
        schoolId: req.user.schoolId,
        studentId: userId,
        date: markDate,
        status,
        remarks,
        markedBy: req.user.userId,
        role: req.user.role,
      });
      return res.json({ message: 'Attendance saved', attendance });
    }

    const record = await Attendance.findOneAndUpdate(
      { schoolId: req.user.schoolId, userId, date: markDate, subjectId: null },
      { status, remarks, markedBy: req.user.userId, markedByModel: req.user.role === 'teacher' ? 'Teacher' : 'User' },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    res.json({ message: 'Attendance saved', attendance: record });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── Legacy: Mark Class Attendance ────────────────────────── */
exports.markClassAttendance = async (req, res) => {
  try {
    const { classId, date, attendanceData } = req.body;
    if (!Array.isArray(attendanceData)) {
      return res.status(400).json({ message: 'Attendance data must be an array' });
    }
    const markDate = new Date(date);
    markDate.setHours(0, 0, 0, 0);

    if (process.env.DB_ENGINE === 'mysql') {
      const { markClassAttendance } = require('../repositories/mysqlAttendanceRepository');
      const marked = await markClassAttendance({
        schoolId: req.user.schoolId,
        classId,
        date: markDate,
        entries: attendanceData,
        markedBy: req.user.userId,
        role: req.user.role,
      });
      return res.json({ message: 'Class attendance marked successfully', marked });
    }

    const results = [];
    for (const entry of attendanceData) {
      const { userId, status, remarks } = entry;
      const record = await Attendance.findOneAndUpdate(
        { schoolId: req.user.schoolId, userId, classId, date: markDate, subjectId: null },
        { status, remarks, markedBy: req.user.userId, markedByModel: req.user.role === 'teacher' ? 'Teacher' : 'User' },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      results.push(record);
    }
    res.json({ message: 'Class attendance marked successfully', marked: results.length });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── Legacy: Get User Attendance ─────────────────────────── */
exports.getUserAttendance = async (req, res) => {
  try {
    const { userId } = req.params;
    const { month, year, page = 1, limit = 100 } = req.query;

    if (process.env.DB_ENGINE === 'mysql') {
      let startDate;
      let endDate;
      if (month && year) {
        startDate = new Date(year, month - 1, 1);
        endDate = new Date(year, month, 0);
      }
      const { getUserAttendance } = require('../repositories/mysqlAttendanceRepository');
      const result = await getUserAttendance({
        schoolId: req.user.schoolId,
        userId,
        startDate,
        endDate,
        pageValue: page,
        limitValue: limit,
      });
      return res.json({ attendance: result.attendance, stats: result.stats });
    }

    let query = { userId, schoolId: req.user.schoolId };
    if (month && year) {
      query.date = {
        $gte: new Date(year, month - 1, 1),
        $lte: new Date(year, month, 0),
      };
    }

    const attendance = await Attendance.find(query)
      .populate('subjectId', 'name code')
      .populate('markedBy', 'name')
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .sort({ date: -1 });

    const total = attendance.length;
    const presentCount = attendance.filter(a => a.status === 'Present').length;
    const absentCount = attendance.filter(a => a.status === 'Absent').length;
    const percentage = total > 0 ? ((presentCount / total) * 100).toFixed(2) : 0;

    res.json({
      attendance,
      stats: { total, present: presentCount, absent: absentCount, percentage },
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

/* ─── Legacy: Get Class Attendance Report ──────────────────── */
exports.getClassAttendanceReport = async (req, res) => {
  try {
    const { classId, month, year } = req.query;

    if (process.env.DB_ENGINE === 'mysql') {
      if (!classId) return res.status(400).json({ message: 'classId required' });
      let startDate;
      let endDate;
      if (month && year) {
        startDate = new Date(year, month - 1, 1);
        endDate = new Date(year, month, 0);
      }
      const { getClassAttendanceReport } = require('../repositories/mysqlAttendanceRepository');
      const report = await getClassAttendanceReport({
        schoolId: req.user.schoolId,
        classId,
        startDate,
        endDate,
      });
      return res.json({ report });
    }

    const students = await Student.find({ classId, schoolId: req.user.schoolId });
    const report = [];
    for (const student of students) {
      let query = { userId: student._id };
      if (month && year) {
        query.date = {
          $gte: new Date(year, month - 1, 1),
          $lte: new Date(year, month, 0),
        };
      }
      const att = await Attendance.find(query);
      const presentCount = att.filter(a => a.status === 'Present').length;
      const percentage = att.length > 0 ? ((presentCount / att.length) * 100).toFixed(2) : 0;
      report.push({
        studentId: student._id,
        name: student.name,
        rollNumber: student.rollNumber,
        totalDays: att.length,
        presentDays: presentCount,
        percentage,
      });
    }
    res.json({ report });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};
