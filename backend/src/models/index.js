'use strict';

/**
 * The twenty-four models, backed by Supabase PostgreSQL.
 *
 * Every `require('../models')` in the codebase is unchanged from the
 * MongoDB version — that was the point of the migration: it replaced the
 * data layer, not the call sites that use it.
 *
 * The Mongoose schemas that used to live beside this file were removed once
 * the e2e suite passed against Supabase. supabase/migrations/001_schema.sql
 * is now the definition of the data model, and scripts/finish-migration.js
 * records what it removed under .migration-backup/.
 */
const { makeModel } = require('../db/supabase/model');

const MODELS = [
  'User',
  'Employee',
  'Attendance',
  'QrCode',
  'OtpVerification',
  'OfficeLocation',
  'BackgroundReference',
  'LeaveRequest',
  'Shift',
  'AttendanceCorrection',
  'AuditLog',
  'Holiday',
  // Onboarding runs before an employee record exists; see
  // supabase/migrations/007_onboarding.sql.
  'OnboardingCandidate',
  'OnboardingDocument',
  'BackgroundCheck',
  'OrientationTask',
  // Offboarding runs while the employee still exists and ends by taking
  // their access away; see supabase/migrations/008_offboarding.sql.
  'ExitRequest',
  'ExitClearance',
  'ExitDocument',
  'ExitSettlement',
  // Payroll: the contract, the month's run, the slip and its delivery;
  // see supabase/migrations/009_payroll.sql.
  'SalaryStructure',
  'PayrollRun',
  'Payslip',
  'DistributionLog',
];

for (const name of MODELS) module.exports[name] = makeModel(name);
