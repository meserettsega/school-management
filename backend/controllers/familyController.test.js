jest.mock('../models/Family', () => ({
  findOne: jest.fn(),
}));

jest.mock('../repositories/mysqlFamilyRepository', () => ({
  getFamilyById: jest.fn(),
}));

const Family = require('../models/Family');
const { getFamilyById } = require('../repositories/mysqlFamilyRepository');
const familyController = require('./familyController');

describe('family controller MySQL routing', () => {
  const originalDbEngine = process.env.DB_ENGINE;

  beforeEach(() => {
    process.env.DB_ENGINE = 'mysql';
    jest.clearAllMocks();
  });

  afterAll(() => {
    if (originalDbEngine === undefined) {
      delete process.env.DB_ENGINE;
    } else {
      process.env.DB_ENGINE = originalDbEngine;
    }
  });

  test('loads the signed-in family profile from MySQL without querying Mongoose', async () => {
    const family = { _id: 'family-id', name: 'Family' };
    getFamilyById.mockResolvedValue(family);
    const req = { user: { userId: 'family-id', schoolId: 'school-id' } };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    await familyController.getMyFamily(req, res);

    expect(getFamilyById).toHaveBeenCalledWith({
      familyId: 'family-id',
      schoolId: 'school-id',
    });
    expect(Family.findOne).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ family });
  });
});
