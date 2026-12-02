jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const {
  listComplaints,
  listExams,
  listFamilies,
  listFeeStructures,
  listNotices,
  listStudentFeesByStandard,
} = require('./mysqlDashboardRepository');

describe('MySQL dashboard repository', () => {
  let pool;

  beforeEach(() => {
    pool = { execute: jest.fn() };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('lists families with linked children and school-scoped search', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'family-id',
          school_id: 'school-id',
          name: 'Family',
          email: 'family@example.com',
          is_active: 1,
          absence_reason_approval: 1,
          fee_notifications: 1,
          result_alerts: 1,
          event_alerts: 1,
          sms_alerts: 0,
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[
        {
          family_id: 'family-id',
          student_id: 'student-id',
          relation: 'Parent',
          student_name: 'Student',
          linked_student_name: 'Student',
          linked_admission_number: 'ADM-1',
          class_id: 'class-id',
          standard: '1',
          division: 'A',
        },
      ]])
      .mockResolvedValueOnce([[]]);

    const result = await listFamilies({
      schoolId: 'school-id',
      page: '1',
      limit: '1000',
      search: 'Family',
    });

    expect(result.families[0].children[0].studentId).toMatchObject({
      _id: 'student-id',
      name: 'Student',
      classId: { standard: '1', division: 'A' },
    });
    expect(result.pagination).toEqual({ total: 1, pages: 1, currentPage: 1 });
    expect(pool.execute.mock.calls[0][1]).toEqual([
      'school-id',
      '%Family%',
      '%Family%',
      '%Family%',
      1000,
      0,
    ]);
  });

  test('lists school exams with populated class and subject projections', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'exam-id',
          school_id: 'school-id',
          class_id: 'class-id',
          subject_id: 'subject-id',
          standard: '2',
          division: 'B',
          student_count: 21,
          subject_name: 'Science',
          subject_code: 'SCI',
          total_marks: '100',
          passing_marks: '40',
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]]);

    const result = await listExams({
      schoolId: 'school-id',
      page: 1,
      limit: 10,
    });

    expect(result.exams[0]).toMatchObject({
      _id: 'exam-id',
      classId: { _id: 'class-id', standard: '2', division: 'B', studentCount: 21 },
      subjectId: { _id: 'subject-id', name: 'Science', code: 'SCI' },
      totalMarks: 100,
      passingMarks: 40,
    });
    expect(result.pagination).toEqual({ total: 1, pages: 1, currentPage: 1 });
  });

  test('filters notices by school and role while loading attachment rows', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'notice-id',
          school_id: 'school-id',
          title: 'Update',
          created_by: 'teacher-id',
          created_by_model: 'Teacher',
          created_by_name: 'Teacher',
          target_audience: 'Teachers',
          is_pinned: 1,
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[
        { notice_id: 'notice-id', url: 'https://example.test/notice.pdf' },
      ]]);

    const result = await listNotices({
      schoolId: 'school-id',
      userId: 'user-id',
      role: 'teacher',
      page: 1,
      limit: 10,
    });

    expect(result.notices[0]).toMatchObject({
      _id: 'notice-id',
      createdBy: { _id: 'teacher-id', name: 'Teacher' },
      attachments: ['https://example.test/notice.pdf'],
      isPinned: true,
    });
    expect(pool.execute.mock.calls[0][1]).toEqual([
      'school-id',
      'All',
      'user-id',
      'Teachers',
      10,
      0,
    ]);
  });

  test('lists complaints with attachments and school-scoped filters', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'complaint-id',
          school_id: 'school-id',
          raised_by: 'student-id',
          raised_by_model: 'Student',
          raised_by_name: 'Student',
          raised_by_email: 'student@example.com',
          raised_by_role: 'student',
          status: 'Pending',
        },
      ]])
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[
        { complaint_id: 'complaint-id', url: 'https://example.test/evidence.pdf' },
      ]])
      .mockResolvedValueOnce([[]]);

    const result = await listComplaints({
      schoolId: 'school-id',
      status: 'Pending',
      page: 1,
      limit: 10,
    });

    expect(result.complaints[0]).toMatchObject({
      _id: 'complaint-id',
      raisedBy: {
        _id: 'student-id',
        name: 'Student',
        email: 'student@example.com',
        role: 'student',
      },
      attachments: ['https://example.test/evidence.pdf'],
    });
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id', 'Pending', 10, 0]);
  });

  test('maps fee structures without querying Mongoose', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        id: 'fee-structure-id',
        school_id: 'school-id',
        standard: '3',
        total_amount: '1200.00',
        total_months: 12,
        total_installments: 4,
        q1_amount: '300.00',
        q2_amount: '300.00',
        q3_amount: '300.00',
        q4_amount: '300.00',
      },
    ]]);

    await expect(listFeeStructures('school-id')).resolves.toMatchObject([
      {
        _id: 'fee-structure-id',
        standard: '3',
        totalAmount: 1200,
        q4Amount: 300,
      },
    ]);
  });

  test('joins student fee records and installment payment details', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'student-fee-id',
          school_id: 'school-id',
          student_id: 'student-id',
          class_id: 'class-id',
          student_name: 'Student',
          student_email: 'student@example.com',
          roll_number: '11',
          standard: '4',
          division: 'C',
          q1_status: 'Paid',
          q2_status: 'Pending',
        },
      ]])
      .mockResolvedValueOnce([[
        {
          student_fee_id: 'student-fee-id',
          installment_number: 1,
          paid_date: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]]);

    const fees = await listStudentFeesByStandard({
      schoolId: 'school-id',
      standard: '4',
    });

    expect(fees[0]).toMatchObject({
      _id: 'student-fee-id',
      studentId: { _id: 'student-id', name: 'Student', rollNumber: '11' },
      classId: { _id: 'class-id', standard: '4', division: 'C' },
      q1Status: 'Paid',
      paidInstallments: [1],
    });
    expect(fees[0].paidDates[1]).toEqual(new Date('2026-01-01T00:00:00.000Z'));
  });
});
