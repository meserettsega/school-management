import { describe, expect, it } from 'vitest';
import { collectResults, getLevel } from './semesterCertificate';

describe('semester certificate results', () => {
  it('aggregates selected exams by subject and ranks students by total percentage', () => {
    const result = collectResults([
      {
        data: {
          results: [
            { studentId: { _id: 'student-a', name: 'Student A' }, subjectId: { _id: 'math', name: 'Mathematics' }, marks: 90, outOfMarks: 100 },
            { studentId: { _id: 'student-b', name: 'Student B' }, subjectId: { _id: 'math', name: 'Mathematics' }, marks: 80, outOfMarks: 100 },
          ],
        },
      },
      {
        data: {
          results: [
            { studentId: { _id: 'student-a', name: 'Student A' }, subjectId: { _id: 'math', name: 'Mathematics' }, marks: 40, outOfMarks: 50 },
            { studentId: { _id: 'student-b', name: 'Student B' }, subjectId: { _id: 'english', name: 'English' }, marks: 45, outOfMarks: 50 },
          ],
        },
      },
    ], 'student-a');

    expect(result).toMatchObject({
      total: 130,
      outOf: 150,
      percentage: 86.67,
      rank: 1,
      classSize: 2,
      subjects: [{ name: 'Mathematics', marks: 130, outOf: 150 }],
    });
  });

  it('returns no certificate result when the student has no marks in the selected exams', () => {
    expect(collectResults([{ data: { results: [] } }], 'student-a')).toBeNull();
  });

  it('maps result percentages to the certificate achievement labels', () => {
    expect(getLevel(82)).toBe('Very good');
    expect(getLevel(55)).toBe('Needs support');
  });
});
