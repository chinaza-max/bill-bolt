import { Op } from 'sequelize';
import { pathToFileURL } from 'url';
import db from '../src/db/index.js';
import { User } from '../src/db/models/index.js';

/**
 * Add email addresses to this array to manually set `isEmailValid = true`.
 * Processed automatically on server startup/deploy and when run directly:
 *   node scripts/verify-emails.js
 */
export const EMAILS_TO_VERIFY = [
  // 'example@gmail.com',
  'handsofpk@gmail.com',
  'hamletking249@gmail.com'
];

export async function verifyManualEmails(emails = EMAILS_TO_VERIFY) {
  const normalized = [
    ...new Set(
      (emails || [])
        .map((e) => String(e || '').trim().toLowerCase())
        .filter(Boolean)
    ),
  ];

  if (normalized.length === 0) {
    console.log('[VERIFY_EMAILS] No emails in EMAILS_TO_VERIFY.');
    return { checked: 0, updated: 0 };
  }

  const [updatedCount] = await User.update(
    { isEmailValid: true },
    {
      where: {
        emailAddress: { [Op.in]: normalized },
        isEmailValid: false,
        isDeleted: false,
      },
    }
  );

  console.log(
    `[VERIFY_EMAILS] Processed ${normalized.length} email(s); verified ${updatedCount} user(s).`
  );
  return { checked: normalized.length, updated: updatedCount };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  db.connectDB()
    .then(() => verifyManualEmails())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[VERIFY_EMAILS] Failed:', err);
      process.exit(1);
    });
}
