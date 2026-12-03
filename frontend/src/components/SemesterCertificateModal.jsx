import React, { useMemo, useState } from 'react';
import { Award, BookOpen, CalendarDays, GraduationCap, Printer, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import apiClient from '../utils/apiClient';
import { collectResults, getAcademicYear, getId, getLevel } from '../utils/semesterCertificate';
import './SemesterCertificate.css';

export default function SemesterCertificateModal({ student, exams, schoolName, onClose }) {
  const [semester, setSemester] = useState('First semester');
  const [academicYear, setAcademicYear] = useState(() => getAcademicYear(student));
  const [selectedExamIds, setSelectedExamIds] = useState([]);
  const [certificate, setCertificate] = useState(null);
  const [loading, setLoading] = useState(false);

  const studentClassId = getId(student.classId);
  const classExams = useMemo(
    () => exams.filter((exam) => getId(exam.classId) === studentClassId),
    [exams, studentClassId]
  );
  const classLabel = [
    student.classId?.standard ? `Grade ${student.classId.standard}` : '',
    student.division || student.classId?.division ? `Section ${student.division || student.classId?.division}` : '',
  ].filter(Boolean).join(', ');

  const toggleExam = (examId) => {
    setSelectedExamIds((current) => (
      current.includes(examId)
        ? current.filter((id) => id !== examId)
        : [...current, examId]
    ));
    setCertificate(null);
  };

  const generateCertificate = async (event) => {
    event.preventDefault();
    if (selectedExamIds.length === 0) {
      toast.error('Select at least one exam for this semester.');
      return;
    }

    setLoading(true);
    try {
      const responses = await Promise.all(
        selectedExamIds.map((examId) => apiClient.get(`/marks/exam/${examId}`))
      );
      const result = collectResults(responses, student._id);
      if (!result || result.outOf <= 0) {
        toast.error('No marks are recorded for this student in the selected exams.');
        return;
      }

      setCertificate({
        ...result,
        semester,
        academicYear,
        issuedAt: new Date(),
        number: `SEM-${academicYear.replace(/[^0-9]/g, '').slice(0, 4)}-${student._id.slice(-6).toUpperCase()}`,
      });
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not load the selected exam results.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="certificate-modal fixed inset-0 z-[120] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:p-6">
      <div className="certificate-dialog w-full max-w-5xl overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-7">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">Student records</p>
            <h2 className="mt-1 text-xl font-extrabold text-slate-900">Semester certificate</h2>
            <p className="mt-1 text-sm text-slate-500">Choose the exams whose recorded marks will appear on the certificate.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900" aria-label="Close certificate">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[320px_minmax(0,1fr)]">
          <form onSubmit={generateCertificate} className="space-y-5">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Student</p>
              <p className="mt-1 font-bold text-slate-900">{student.name}</p>
              <p className="mt-1 text-sm text-slate-600">{classLabel || 'Class not assigned'}</p>
              <p className="text-sm text-slate-600">{student.admissionNumber || student.studentId || student.rollNumber || ''}</p>
            </div>

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Semester</span>
              <select value={semester} onChange={(event) => setSemester(event.target.value)} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-100">
                <option>First semester</option>
                <option>Second semester</option>
                <option>Third semester</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Academic year</span>
              <input value={academicYear} onChange={(event) => setAcademicYear(event.target.value)} required className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-4 focus:ring-blue-100" />
            </label>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-700">Exams in this class</span>
                <span className="text-xs text-slate-500">{selectedExamIds.length} selected</span>
              </div>
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-slate-200 p-2">
                {classExams.length === 0 ? (
                  <p className="p-3 text-sm text-slate-500">No exams are available for this student’s class.</p>
                ) : classExams.map((exam) => (
                  <label key={exam._id} className="flex cursor-pointer items-start gap-3 rounded-lg p-2.5 transition hover:bg-blue-50">
                    <input type="checkbox" checked={selectedExamIds.includes(exam._id)} onChange={() => toggleExam(exam._id)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600" />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-800">{exam.name}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        {exam.subjectId?.name || 'Multiple subjects'}
                        {exam.date ? ` · ${new Date(exam.date).toLocaleDateString()}` : ''}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <button type="submit" disabled={loading || classExams.length === 0} className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60">
              <Award className="h-4 w-4" />
              {loading ? 'Loading exam results…' : 'Preview certificate'}
            </button>
          </form>

          <div className="min-w-0">
            {certificate ? (
              <div className="certificate-page">
                <aside className="certificate-sidebar">
                  <div className="certificate-monogram">{schoolName?.slice(0, 1) || 'S'}</div>
                  <p className="certificate-school-side">{schoolName || 'SchoolHub'}</p>
                  <div className="certificate-sidebar-rule" />
                  <Award className="mx-auto mt-8 h-8 w-8 text-amber-300" />
                  <p className="mt-3 text-sm font-bold">Semester achievement</p>
                  <div className="certificate-number">
                    <span>Certificate no.</span>
                    <strong>{certificate.number}</strong>
                  </div>
                </aside>

                <div className="certificate-content">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-sm font-bold text-slate-900">{schoolName || 'SchoolHub'}</p>
                      <p className="text-xs text-slate-500">Official academic record</p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <span className="block">Academic year</span>
                      <strong className="text-sm text-slate-900">{certificate.academicYear}</strong>
                    </div>
                  </div>

                  <div className="mt-7 flex flex-wrap items-end gap-x-3 gap-y-1">
                    <h2 className="text-3xl font-extrabold tracking-tight text-blue-900">Semester Certificate</h2>
                    <span className="pb-1 text-sm text-slate-500">{certificate.semester}</span>
                  </div>
                  <p className="mt-4 text-sm text-slate-600">This is to certify that</p>
                  <h3 className="mt-1 border-b-2 border-amber-300 pb-2 text-2xl font-bold text-slate-900">{student.name}</h3>
                  <p className="mt-2 text-sm text-slate-600">
                    has completed {certificate.semester.toLowerCase()} of {classLabel || 'their class'}.
                  </p>

                  <div className="certificate-subjects">
                    {certificate.subjects.map((subject) => {
                      const percentage = subject.outOf ? (subject.marks / subject.outOf) * 100 : 0;
                      return (
                        <div key={subject.name} className="certificate-subject">
                          <span className="truncate">{subject.name}</span>
                          <span className="certificate-score-track"><span style={{ width: `${Math.min(100, percentage)}%` }} /></span>
                          <strong>{subject.marks}/{subject.outOf}</strong>
                        </div>
                      );
                    })}
                  </div>

                  <div className="certificate-summary">
                    <div><span>Total</span><strong>{certificate.total} / {certificate.outOf}</strong></div>
                    <div><span>Average</span><strong>{certificate.percentage.toFixed(1)}%</strong></div>
                    <div><span>Rank in class</span><strong>{certificate.rank} of {certificate.classSize}</strong></div>
                    <div className="certificate-level"><span>Achievement level</span><strong>{getLevel(certificate.percentage)}</strong></div>
                  </div>
                  <p className="mt-2 text-[10px] text-slate-500">Rank is calculated among students with marks recorded in the selected exams.</p>

                  <div className="certificate-signatures">
                    <div><span>Class teacher</span></div>
                    <div><span>School principal</span></div>
                    <div className="certificate-issued"><span>Date issued</span><strong>{certificate.issuedAt.toLocaleDateString()}</strong></div>
                  </div>
                  <p className="certificate-proof">Issued from the school’s recorded exam results · {certificate.number}</p>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-6 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-100 text-blue-700"><GraduationCap className="h-7 w-7" /></div>
                <h3 className="mt-4 font-bold text-slate-900">Certificate preview</h3>
                <p className="mt-1 max-w-sm text-sm text-slate-500">Select the semester exams and preview the student’s recorded results.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-3 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1"><BookOpen className="h-3.5 w-3.5" /> Exam results</span>
                  <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" /> Academic year</span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4 sm:px-7">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">Close</button>
          {certificate && (
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-blue-800">
              <Printer className="h-4 w-4" /> Print certificate
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
