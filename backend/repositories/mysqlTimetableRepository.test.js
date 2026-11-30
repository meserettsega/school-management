jest.mock('../config/mysqlDatabase', () => ({
  getMysqlPool: jest.fn(),
}));

const { getMysqlPool } = require('../config/mysqlDatabase');
const { getConfig, listTimetables } = require('./mysqlTimetableRepository');

describe('MySQL timetable repository', () => {
  let pool;

  beforeEach(() => {
    pool = { execute: jest.fn() };
    getMysqlPool.mockReturnValue(pool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('loads config and its normalized working-day and break rows', async () => {
    pool.execute
      .mockResolvedValueOnce([[
        {
          id: 'config-id',
          school_id: 'school-id',
          school_start_time: '08:00',
          school_end_time: '14:00',
          lecture_duration_minutes: 45,
          academic_year: '2026-2027',
        },
      ]])
      .mockResolvedValueOnce([[
        { day_of_week: 'Monday' },
        { day_of_week: 'Tuesday' },
      ]])
      .mockResolvedValueOnce([[
        { name: 'Lunch', start_time: '12:00', end_time: '12:30' },
      ]]);

    await expect(getConfig('school-id')).resolves.toMatchObject({
      _id: 'config-id',
      schoolId: 'school-id',
      lectureDurationMinutes: 45,
      workingDays: ['Monday', 'Tuesday'],
      breaks: [{ name: 'Lunch', startTime: '12:00', endTime: '12:30' }],
    });
  });

  test('groups timetable slots and populates class, subject, and teacher details', async () => {
    pool.execute.mockResolvedValueOnce([[
      {
        timetable_id: 'timetable-id',
        school_id: 'school-id',
        class_id: 'class-id',
        day_of_week: 'Monday',
        class_standard: '1',
        class_division: 'A',
        slot_id: 1,
        start_time: '08:00',
        end_time: '08:45',
        subject_id: 'subject-id',
        subject_name: 'Math',
        subject_code: 'MATH',
        teacher_id: 'teacher-id',
        teacher_name: 'Teacher',
        is_break: 0,
        break_name: '',
        room: '101',
      },
    ]]);

    const result = await listTimetables({ schoolId: 'school-id' });

    expect(pool.execute.mock.calls[0][0]).toContain('WHERE timetables.school_id = ?');
    expect(pool.execute.mock.calls[0][1]).toEqual(['school-id']);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      _id: 'timetable-id',
      classId: { _id: 'class-id', standard: '1', division: 'A' },
      slots: [{
        subjectId: { _id: 'subject-id', name: 'Math', code: 'MATH' },
        teacherId: { _id: 'teacher-id', name: 'Teacher' },
        isBreak: false,
        room: '101',
      }],
    });
  });
});
