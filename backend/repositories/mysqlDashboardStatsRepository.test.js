jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  getAdminStats,
  getAnalytics,
  getStudentStats,
  getTeacherStats,
} = require('./mysqlDashboardStatsRepository');

describe('MySQL dashboard stats repository', () => {
  let pool;

  beforeEach(() => {
    pool = { execute: jest.fn() };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('loads student dashboard metrics only for the authenticated school and student', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ class_id: 'class-id' }]])
      .mockResolvedValueOnce([[{ total: 4, present: '3' }]])
      .mockResolvedValueOnce([[{ average: '82.5' }]])
      .mockResolvedValueOnce([[{ total: 2 }]])
      .mockResolvedValueOnce([[{ total: 1 }]]);

    const result = await getStudentStats({ schoolId: 'school-id', studentId: 'student-id' });

    expect(pool.execute.mock.calls.slice(0, 5).map((call) => call[1])).toEqual([
      ['student-id', 'school-id'],
      ['school-id', 'student-id'],
      ['school-id', 'student-id'],
      ['school-id', 'class-id', expect.any(Date)],
      ['school-id', 'class-id', expect.any(Date)],
    ]);
    expect(result.stats).toEqual({
      attendancePercentage: '75.00',
      averageMarks: '82.50',
      pendingHomework: 2,
      upcomingExams: 1,
    });
  });

  test('returns not-found for a student outside the school without querying metrics', async () => {
    pool.execute.mockResolvedValueOnce([[]]);

    await expect(getStudentStats({
      schoolId: 'school-id',
      studentId: 'other-school-student',
    })).resolves.toBeNull();
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });

  test('returns teacher assignments and status while counting only assigned school classes', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'teacher-id',
          is_class_teacher: 0,
          class_teacher_of: null,
          employee_status: 'Active',
          is_active: 1,
        },
      ]])
      .mockResolvedValueOnce([[
        {
          class_id: 'class-id',
          standard: '6',
          division: 'A',
          subject_id: 'subject-id',
          subject_name: 'Math',
          subject_code: 'MATH',
        },
      ]])
      .mockResolvedValueOnce([[{ class_id: 'class-id', total: 12 }]])
      .mockResolvedValueOnce([[{ class_id: 'class-id', subject_id: 'subject-id', total: 4 }]])
      .mockResolvedValueOnce([[
        { class_id: 'class-id', subject_id: 'subject-id', status: 'Present' },
        { class_id: 'class-id', subject_id: 'subject-id', status: 'Absent' },
      ]])
      .mockResolvedValueOnce([[{
        id: 'homework-id',
        due_date: new Date(Date.now() + 86400000),
        total_students: 12,
        submitted_count: 7,
      }]])
      .mockResolvedValueOnce([[{ total: 12 }]]);

    const result = await getTeacherStats({ schoolId: 'school-id', teacherId: 'teacher-id' });

    expect(result.teacherStatus).toBe('Active');
    expect(result.assignments[0]).toMatchObject({
      classId: 'class-id',
      classLabel: 'Grade 6 - A',
      subjectId: 'subject-id',
      studentCount: 12,
      periodsPerWeek: 4,
      attendancePercentage: 50,
      attendanceRecords: 2,
    });
    expect(result.stats).toMatchObject({
      totalStudents: 12,
      assignedClasses: 1,
      assignedSubjects: 1,
      periodsPerWeek: 4,
      attendancePercentage: 50,
      upcomingHomework: 1,
      outstandingSubmissions: 5,
    });
    expect(pool.execute.mock.calls[0][1]).toEqual(['teacher-id', 'school-id']);
    expect(pool.execute.mock.calls[1][1]).toEqual(['teacher-id', 'school-id', 'school-id']);
  });

  test('maps analytics arrays to dashboard API field names', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        { id: 'mark-id', percentage: '94.25', created_at: '2025-01-01' },
      ]])
      .mockResolvedValueOnce([[
        { id: 'attendance-id', date: '2025-01-02', status: 'Present' },
      ]])
      .mockResolvedValueOnce([[
        { id: 'complaint-id', status: 'Pending', created_at: '2025-01-03' },
      ]]);

    const result = await getAnalytics('school-id');

    expect(result.performance).toEqual([{
      _id: 'mark-id',
      percentage: 94.25,
      createdAt: '2025-01-01',
    }]);
    expect(result.attendance[0]).toMatchObject({ _id: 'attendance-id', status: 'Present' });
    expect(result.complaints[0]).toMatchObject({ _id: 'complaint-id', status: 'Pending' });
    expect(pool.execute).toHaveBeenCalledTimes(3);
    expect(pool.execute.mock.calls.every((call) => call[1][0] === 'school-id')).toBe(true);
  });

  test('combines school-scoped admin totals, trends, admissions, and fee collection', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          total_students: 20,
          total_teachers: 3,
          total_families: 7,
          total_classes: 4,
          total_attendance: 18,
          pending_complaints: 2,
        },
      ]])
      .mockResolvedValueOnce([[
        { status: 'Present' },
        { status: 'Absent' },
      ]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ name: '6', value: 10 }]])
      .mockResolvedValueOnce([[
        {
          id: 'student-id',
          name: 'Student',
          class_id: 'class-id',
          standard: '6',
          division: 'A',
        },
      ]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[
        {
          standard: '6',
          total_amount: '100',
          q1_amount: '25',
          q2_amount: '25',
          q3_amount: '25',
          q4_amount: '25',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          standard: '6',
          q1_status: 'Paid',
          q2_status: 'Pending',
          q3_status: 'Pending',
          q4_status: 'Pending',
        },
      ]]);

    const result = await getAdminStats('school-id');

    expect(result.stats).toMatchObject({
      totalStudents: 20,
      totalTeachers: 3,
      totalFamilies: 7,
      totalClasses: 4,
      totalAttendance: 18,
      pendingComplaints: 2,
      todayAttendance: 2,
      todayAttendancePercentage: 50,
    });
    expect(result.studentsByGrade).toEqual([{ name: '6', value: 10 }]);
    expect(result.recentAdmissions[0].classId).toEqual({
      _id: 'class-id',
      standard: '6',
      division: 'A',
    });
    expect(result.feeSummary).toEqual({
      expected: 100,
      collected: 25,
      trackedRecords: 1,
      pendingRecords: 1,
    });
    expect(pool.execute).toHaveBeenCalledTimes(9);
    expect(pool.execute.mock.calls.every((call) => call[1][0] === 'school-id')).toBe(true);
  });
});
