import { Workbook, type Cell, type DataValidation } from 'exceljs';
import { STUDENT_SPECIALTIES } from '../../supabase/functions/_shared/student-import';
import { STUDENT_IMPORT_HEADERS, type StudentImportRows } from './studentBulkImport';

const SHEET = 'Students';
const SETTINGS = 'Template settings';
const LAST_TEMPLATE_ROW = 1001;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function buildStudentWorkbook(school: string, learnerProgram: string, schoolId?: string): Promise<Blob> {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  // Excel keeps a stable campus identifier even when two schools share a display name.
  // The server independently authorizes the selected school for each batch.
  if (schoolId) {
    const settings = workbook.addWorksheet(SETTINGS, { state: 'hidden' });
    settings.addRow(['school_id', schoolId]);
    settings.addRow(['learner_program', learnerProgram]);
  }
  sheet.columns = [
    { width: Math.min(75, Math.max(34, school.length + 5)) }, { width: 28 }, { width: 36 }, { width: 24 }, { width: 28 }, { width: 20 },
  ];
  for (const column of sheet.columns) column.numFmt = '@';

  sheet.getRow(1).values = [...STUDENT_IMPORT_HEADERS];
  sheet.getRow(1).height = 26;
  sheet.properties.defaultRowHeight = 19;
  sheet.getColumn('E').width = 30;
  sheet.getColumn('F').width = 23;
  sheet.getRow(1).eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF19364B' } };
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { vertical: 'middle' };
  });
  const dropdown: DataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: [`"${STUDENT_SPECIALTIES.join(',')}"`],
    showErrorMessage: true,
    errorStyle: 'stop',
    errorTitle: 'Check specialty',
    error: 'Choose a specialty from the list.',
    showInputMessage: true,
    promptTitle: 'Student specialty',
    prompt: 'Choose a specialty from the list.',
  };

  // ExcelJS 4.4 omits the range writer from its TypeScript definitions.
  const rangeValidation = (sheet as typeof sheet & {
    dataValidations: { add(range: string, rule: DataValidation): void };
  }).dataValidations;
  rangeValidation.add(`E2:E${LAST_TEMPLATE_ROW}`, dropdown);

  for (let row = 2; row <= LAST_TEMPLATE_ROW; row += 1) {
    sheet.getCell(`A${row}`).value = school;
    sheet.getCell(`F${row}`).value = learnerProgram;
    for (const column of ['A','F']) {
      const cell = sheet.getCell(column + row);
      cell.font = {name:'Calibri',size:11,color:{argb:'FF3B5264'}};
      cell.fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FFF0F6FA'}};
    }
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], { type: XLSX });
}

function cellText(cell: Cell): string {
  const value = cell.value;
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value || 'error' in value)) {
    throw new Error(`Cell ${cell.address}: Replace the formula or error with plain text.`);
  }
  return cell.text;
}

export async function readStudentWorkbook(file: File, selection?: {id: string; program: string}): Promise<StudentImportRows> {
  const workbook = new Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const settings = workbook.getWorksheet(SETTINGS);
  if (settings && selection) {
    if (cellText(settings.getCell('B1')) !== selection.id) {
      throw new Error('This workbook was downloaded for a different school. Use the template for the selected school.');
    }
    if (cellText(settings.getCell('B2')) !== selection.program) {
      throw new Error('This workbook was downloaded for a different learner program.');
    }
  }
  const sheet = workbook.getWorksheet(SHEET) ?? workbook.worksheets.find(page => page.name !== SETTINGS);
  if (!sheet) throw new Error('The workbook does not contain a student sheet.');

  const rows: StudentImportRows = [];
  const width = sheet.getRow(1).cellCount;
  sheet.eachRow((row, number) => {
    rows[number - 1] = Array.from({ length: Math.max(width, row.cellCount) }, (_, index) => cellText(row.getCell(index + 1)));
  });
  return Array.from(rows, row => row ?? []);
}
