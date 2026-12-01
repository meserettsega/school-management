jest.mock('../repositories/mysqlTeacherRepository', () => ({
  getTeacherById: jest.fn(),
}));

const Teacher = require('../models/Teacher');
const mysqlTeachers = require('../repositories/mysqlTeacherRepository');
const teacherController = require('./teacherController');

describe('teacherController with MySQL', () => {
  let originalDbEngine;
  let req;
  let res;
  let findById;

  beforeEach(() => {
    originalDbEngine = process.env.DB_ENGINE;
    process.env.DB_ENGINE = 'mysql';
    req = {
      params: { id: 'teacher-id' },
      user: { schoolId: 'school-id', userId: 'admin-id', role: 'admin' },
    };
    res = {
      json: jest.fn(),
      status: jest.fn().mockReturnThis(),
    };
    findById = jest.spyOn(Teacher, 'findById');
  });

  afterEach(() => {
    findById.mockRestore();
    if (originalDbEngine === undefined) {
      delete process.env.DB_ENGINE;
    } else {
      process.env.DB_ENGINE = originalDbEngine;
    }
    jest.clearAllMocks();
  });

  test('gets teacher details from MySQL and never calls Mongoose', async () => {
    const teacher = { _id: 'teacher-id', name: 'Teacher' };
    mysqlTeachers.getTeacherById.mockResolvedValue(teacher);

    await teacherController.getTeacherById(req, res);

    expect(mysqlTeachers.getTeacherById).toHaveBeenCalledWith({
      schoolId: 'school-id',
      teacherId: 'teacher-id',
    });
    expect(findById).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ teacher });
    expect(res.status).not.toHaveBeenCalled();
  });

  test('returns not found when the teacher is outside the tenant or absent', async () => {
    mysqlTeachers.getTeacherById.mockResolvedValue(null);

    await teacherController.getTeacherById(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ message: 'Teacher not found' });
    expect(findById).not.toHaveBeenCalled();
  });
});
