export const getId = (value) => (value && typeof value === 'object' ? value._id : value);

export const getLevel = (percentage) => {
  if (percentage >= 90) return 'Excellent';
  if (percentage >= 80) return 'Very good';
  if (percentage >= 70) return 'Good';
  if (percentage >= 60) return 'Satisfactory';
  return 'Needs support';
};

export const getAcademicYear = (student) => {
  if (student.academicYear) return student.academicYear;
  const year = new Date().getFullYear();
  return `${year}/${String(year + 1).slice(-2)}`;
};

export const collectResults = (examResponses, studentId) => {
  const students = new Map();

  examResponses.forEach(({ data }) => {
    (data.results || []).forEach((mark) => {
      const currentStudentId = getId(mark.studentId);
      if (!currentStudentId) return;

      const current = students.get(currentStudentId) || {
        id: currentStudentId,
        name: mark.studentId?.name || '',
        total: 0,
        outOf: 0,
        subjects: new Map(),
      };
      const score = Number(mark.marks) || 0;
      const outOf = Number(mark.outOfMarks) || 0;
      const subjectId = getId(mark.subjectId) || mark.subjectId?.name || 'other';
      const subject = current.subjects.get(subjectId) || {
        name: mark.subjectId?.name || 'Other',
        marks: 0,
        outOf: 0,
      };

      current.total += score;
      current.outOf += outOf;
      subject.marks += score;
      subject.outOf += outOf;
      current.subjects.set(subjectId, subject);
      students.set(currentStudentId, current);
    });
  });

  const rankedStudents = [...students.values()]
    .map((student) => ({
      ...student,
      percentage: student.outOf ? Number(((student.total / student.outOf) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.percentage - a.percentage);
  const studentIndex = rankedStudents.findIndex((student) => student.id === studentId);
  if (studentIndex < 0) return null;

  const target = rankedStudents[studentIndex];
  const rank = rankedStudents.findIndex((student) => student.percentage === target.percentage) + 1;
  return {
    ...target,
    rank,
    classSize: rankedStudents.length,
    subjects: [...target.subjects.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
};
