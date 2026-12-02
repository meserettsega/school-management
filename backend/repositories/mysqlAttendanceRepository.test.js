jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  getClassAttendanceReport,
  getMyAttendance,
  getPeriodStudents,
  getTeacherActivePeriods,
  getUserAttendance,
  markClassAttendance,
  markLegacyAttendance,
  markPeriodAttendance,
  saveSingleAttendance,
  updateAttendance,
} = require('./mysqlAttendanceRepository');

describe('MySQL attendance repository', () => {
  let connection;
  let pool;

  beforeEach(() => {
    connection = {
      beginTransaction: jest.fn().mockResolvedValue(undefined),
      execute: jest.fn(),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      release: jest.fn(),
    };
    pool = {
      getConnection: jest.fn().mockResolvedValue(connection),
      execute: jest.fn(),
    };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('gets timetable periods and per-period counts for the teacher school', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'teacher-id' }]])
      .mockResolvedValueOnce([[
        {
          timetable_id: 'timetable-id',
          class_id: 'class-id',
          standard: '1',
          division: 'A',
          subject_id: 'subject-id',
          subject_name: 'Math',
          start_time: '08:00',
          end_time: '08:45',
          marked_count: '3',
          total_students: '20',
        },
      ]]);

    const periods = await getTeacherActivePeriods({
      schoolId: 'school-id',
      teacherId: 'teacher-id',
      dayOfWeek: 'Monday',
      todayStart: new Date('2026-12-01T00:00:00'),
      todayEnd: new Date('2026-12-01T23:59:59'),
    });

    expect(periods[0]).toMatchObject({
      timetableId: 'timetable-id',
      classLabel: '1 (A)',
      subjectName: 'Math',
      markedCount: 3,
      totalStudents: 20,
    });
    expect(pool.execute.mock.calls[0][1]).toEqual(['teacher-id', 'school-id']);
  });

  test('returns only class students and an existing attendance map', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([[
        { id: 'student-id', name: 'Student', roll_number: '1', email: 's@example.com' },
      ]])
      .mockResolvedValueOnce([[
        { student_id: 'student-id', status: 'Present' },
      ]]);

    const result = await getPeriodStudents({
      schoolId: 'school-id',
      classId: 'class-id',
      subjectId: null,
      date: '2026-12-01',
    });

    expect(result.students[0]).toMatchObject({ _id: 'student-id', rollNumber: '1' });
    expect(result.existingMap).toEqual({ 'student-id': 'Present' });
    expect(pool.execute.mock.calls[2][1][0]).toBe('school-id');
  });

  test('writes period attendance atomically and validates student status', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([[{ id: 'subject-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(markPeriodAttendance({
      schoolId: 'school-id',
      teacherId: 'teacher-id',
      data: {
        classId: 'class-id',
        subjectId: 'subject-id',
        date: new Date('2026-12-01T00:00:00'),
        startTime: '08:00',
        endTime: '08:45',
        attendanceData: [{ studentId: 'student-id', status: 'Present' }],
      },
    })).resolves.toBe(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);

    connection.execute.mockResolvedValueOnce([[{ id: 'student-id' }]]);
    await expect(markLegacyAttendance({
      schoolId: 'school-id',
      studentId: 'student-id',
      date: new Date(),
      status: 'Excused',
      markedBy: 'admin-id',
      role: 'admin',
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  test('gets student attendance grouped by day and summarizes statuses', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([[
        {
          id: 'attendance-id',
          date: new Date('2026-12-01T10:00:00.000Z'),
          status: 'Present',
          subject_id: 'subject-id',
          subject_name: 'Math',
          subject_code: 'MATH',
        },
        {
          id: 'attendance-id-2',
          date: new Date('2026-12-01T12:00:00.000Z'),
          status: 'Absent',
        },
      ]]);

    const result = await getMyAttendance({
      schoolId: 'school-id',
      studentId: 'student-id',
    });

    expect(result.stats).toEqual({ total: 2, present: 1, absent: 1, percentage: '50.0' });
    expect(result.grouped['2026-12-01']).toHaveLength(2);
  });

  test('updates records only within the school', async () => {
    pool.execute
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        {
          id: 'attendance-id',
          school_id: 'school-id',
          student_id: 'student-id',
          status: 'Absent',
        },
      ]]);

    const record = await updateAttendance({
      schoolId: 'school-id',
      attendanceId: 'attendance-id',
      status: 'Absent',
      remarks: 'Absent',
      userId: 'admin-id',
    });

    expect(record).toMatchObject({ _id: 'attendance-id', status: 'Absent' });
    expect(pool.execute.mock.calls[0][1]).toEqual([
      'Absent',
      'Absent',
      'admin-id',
      'attendance-id',
      'school-id',
    ]);
  });

  test('reports class attendance with date filters bound before tenant filters', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        student_id: 'student-id',
        name: 'Student',
        roll_number: '4',
        total_days: '2',
        present_days: '1',
      },
    ]]);
    const startDate = new Date('2026-12-01');
    const endDate = new Date('2026-12-31');

    const report = await getClassAttendanceReport({
      schoolId: 'school-id',
      classId: 'class-id',
      startDate,
      endDate,
    });

    expect(report[0]).toMatchObject({
      studentId: 'student-id',
      totalDays: 2,
      presentDays: 1,
      percentage: '50.00',
    });
    expect(pool.execute.mock.calls[0][1]).toEqual([
      startDate,
      endDate,
      'school-id',
      'class-id',
    ]);
  });

  test('limits legacy class attendance and user attendance to the school', async () => {
    connection.execute
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([[{ id: 'class-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    await expect(markClassAttendance({
      schoolId: 'school-id',
      classId: 'class-id',
      date: new Date(),
      entries: [{ userId: 'student-id', status: 'Present' }],
      markedBy: 'admin-id',
      role: 'admin',
    })).resolves.toBe(1);

    pool.execute
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ total: 0 }]]);
    const userAttendance = await getUserAttendance({
      schoolId: 'school-id',
      userId: 'student-id',
    });
    expect(userAttendance.attendance).toEqual([]);
    expect(pool.execute.mock.calls[0][1].slice(0, 2)).toEqual(['school-id', 'student-id']);

    connection.execute
      .mockResolvedValueOnce([[{ id: 'student-id' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[
        { id: 'attendance-id', student_id: 'student-id', status: 'Present' },
      ]]);
    const record = await saveSingleAttendance({
      schoolId: 'school-id',
      studentId: 'student-id',
      date: new Date(),
      status: 'Present',
      markedBy: 'admin-id',
      markedByModel: 'User',
    });
    expect(record._id).toBe('attendance-id');
  });
});
