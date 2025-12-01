import 'dotenv/config';
import mysql from 'mysql2/promise';

const {
  DB_HOST = 'localhost',
  DB_PORT = '3306',
  DB_USER = 'root',
  DB_PASSWORD = '',
  DB_NAME = 'biblioteca',
} = process.env;

const pool = mysql.createPool({
  host: DB_HOST,
  port: Number(DB_PORT),
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

export async function initDb() {
  // 1) Crear DB si no existe
  const serverConn = await mysql.createConnection({
    host: DB_HOST,
    port: Number(DB_PORT),
    user: DB_USER,
    password: DB_PASSWORD,
    multipleStatements: true,
  });
  await serverConn.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_spanish_ci;`);
  await serverConn.end();

  // 2) Crear tablas si no existen
  const conn = await mysql.createConnection({
    host: DB_HOST,
    port: Number(DB_PORT),
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    multipleStatements: true,
  });

  const ddl = `
  CREATE TABLE IF NOT EXISTS books (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    author VARCHAR(255) NOT NULL,
    isbn VARCHAR(20) NOT NULL UNIQUE,
    status ENUM('disponible','prestado') NOT NULL DEFAULT 'disponible',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS ejemplars (
    id INT AUTO_INCREMENT PRIMARY KEY,
    book_id INT NOT NULL,
    code VARCHAR(50) NOT NULL UNIQUE,
    status ENUM('disponible','prestado') NOT NULL DEFAULT 'disponible',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ejemplars_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_ejemplar_book (book_id)
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS members (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    document_number VARCHAR(50) NOT NULL UNIQUE,
    membership_number VARCHAR(20) NOT NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS loans (
    id INT AUTO_INCREMENT PRIMARY KEY,
    book_id INT NOT NULL,
    ejemplar_id INT NULL,
    member_id INT NOT NULL,
    start_date DATE NOT NULL,
    due_date DATE NOT NULL,
    returned_at DATE NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_loans_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_loans_ejemplar FOREIGN KEY (ejemplar_id) REFERENCES ejemplars(id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_loans_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    INDEX idx_loans_active (book_id, returned_at)
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS fines (
    id INT AUTO_INCREMENT PRIMARY KEY,
    loan_id INT NOT NULL,
    member_id INT NULL,
    book_id INT NULL,
    amount DECIMAL(10,2) NOT NULL,
    days_late INT NOT NULL DEFAULT 0,
    damaged TINYINT(1) NOT NULL DEFAULT 0,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_fines_loan FOREIGN KEY (loan_id) REFERENCES loans(id) ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_fines_loan (loan_id)
  ) ENGINE=InnoDB;
  `;
  await conn.query(ddl);

  // Lightweight migrations: ensure required columns exist if tables pre-existed with older schema
  // ejemplars table exists (created above); ensure columns if older
  const [ejemplarsTable] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'ejemplars'`,
    [DB_NAME]
  );
  if (ejemplarsTable.length === 0) {
    await conn.query(`CREATE TABLE ejemplars (id INT AUTO_INCREMENT PRIMARY KEY)`);
  }
  // 1) books.status
  const [bookStatusCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'books' AND COLUMN_NAME = 'status'`,
    [DB_NAME]
  );
  if (bookStatusCol.length === 0) {
    await conn.query(`ALTER TABLE books ADD COLUMN status ENUM('disponible','prestado') NOT NULL DEFAULT 'disponible'`);
  }

  // 8) loans.ejemplar_id
  const [loanEjemplarCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'ejemplar_id'`,
    [DB_NAME]
  );
  if (loanEjemplarCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN ejemplar_id INT NULL`);
    // add FK if not exists
    await conn.query(`ALTER TABLE loans ADD CONSTRAINT fk_loans_ejemplar FOREIGN KEY (ejemplar_id) REFERENCES ejemplars(id) ON DELETE SET NULL ON UPDATE CASCADE`);
  }

  // 9) Backfill ejemplars and link existing active loans
  // Create a default ejemplar for any book that has no ejemplars yet
  const [booksNoEj] = await conn.query(
    `SELECT b.id FROM books b LEFT JOIN ejemplars e ON e.book_id = b.id WHERE e.id IS NULL`
  );
  for (const row of booksNoEj) {
    const code = 'EJ-' + String(row.id).padStart(6, '0') + '-01';
    try { await conn.query(`INSERT INTO ejemplars (book_id, code, status) VALUES (?, ?, 'disponible')`, [row.id, code]); } catch {}
  }

  // For loans without ejemplar_id: assign any ejemplar of its book; mark prestado if loan is active
  const [loansNoEj] = await conn.query(
    `SELECT l.id, l.book_id, l.returned_at FROM loans l WHERE l.ejemplar_id IS NULL`
  );
  for (const l of loansNoEj) {
    const [[ej]] = await conn.query(`SELECT id FROM ejemplars WHERE book_id = ? ORDER BY id LIMIT 1`, [l.book_id]);
    if (ej) {
      await conn.query(`UPDATE loans SET ejemplar_id = ? WHERE id = ?`, [ej.id, l.id]);
      if (l.returned_at === null) {
        await conn.query(`UPDATE ejemplars SET status = 'prestado' WHERE id = ?`, [ej.id]);
      }
    }
  }

  // Ensure core columns exist on books: title, author, isbn
  const [bookTitleCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'books' AND COLUMN_NAME = 'title'`,
    [DB_NAME]
  );
  if (bookTitleCol.length === 0) {
    await conn.query(`ALTER TABLE books ADD COLUMN title VARCHAR(255) NULL`);
  }
  const [bookAuthorCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'books' AND COLUMN_NAME = 'author'`,
    [DB_NAME]
  );
  if (bookAuthorCol.length === 0) {
    await conn.query(`ALTER TABLE books ADD COLUMN author VARCHAR(255) NULL`);
  }
  const [bookIsbnCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'books' AND COLUMN_NAME = 'isbn'`,
    [DB_NAME]
  );
  if (bookIsbnCol.length === 0) {
    await conn.query(`ALTER TABLE books ADD COLUMN isbn VARCHAR(20) NULL`);
  }

  // 2) members.membership_number
  // Ensure members.document_number exists first (older schemas may lack it)
  // Ensure members.name exists
  const [memberNameCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'name'`,
    [DB_NAME]
  );
  if (memberNameCol.length === 0) {
    await conn.query(`ALTER TABLE members ADD COLUMN name VARCHAR(255) NULL`);
  }

  // Legacy: if there is a 'dni' column or index, normalize to 'document_number'
  const [dniCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'dni'`,
    [DB_NAME]
  );
  const [hasDocCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'document_number'`,
    [DB_NAME]
  );
  if (dniCol.length > 0 && hasDocCol.length === 0) {
    // Rename dni -> document_number preserving data, make it VARCHAR(50)
    await conn.query(`ALTER TABLE members CHANGE COLUMN dni document_number VARCHAR(50)`);
  }
  // Remove legacy unique index named 'dni' if it exists; we'll re-ensure uniqueness on document_number later
  const [dniIdx] = await conn.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND INDEX_NAME = 'dni'`,
    [DB_NAME]
  );
  if (dniIdx.length > 0) {
    try { await conn.query(`ALTER TABLE members DROP INDEX dni`); } catch {}
  }

  // Legacy: handle 'numero_socio' column or index
  const [numSocCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'numero_socio'`,
    [DB_NAME]
  );
  const [mshipCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'membership_number'`,
    [DB_NAME]
  );
  if (numSocCol.length > 0 && mshipCol.length === 0) {
    // Rename numero_socio -> membership_number preserving data
    await conn.query(`ALTER TABLE members CHANGE COLUMN numero_socio membership_number VARCHAR(20)`);
  } else if (numSocCol.length > 0 && mshipCol.length > 0) {
    // Both columns exist: drop legacy column to avoid default '' duplicate issues
    try { await conn.query(`ALTER TABLE members DROP COLUMN numero_socio`); } catch {}
  }
  // Drop legacy index named 'numero_socio' if exists
  const [numSocIdx] = await conn.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND INDEX_NAME = 'numero_socio'`,
    [DB_NAME]
  );
  if (numSocIdx.length > 0) {
    try { await conn.query(`ALTER TABLE members DROP INDEX numero_socio`); } catch {}
  }
  const [memberDocCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'document_number'`,
    [DB_NAME]
  );
  if (memberDocCol.length === 0) {
    // Add as NULLable to avoid issues if table has data; app enforces NOT NULL on inserts
    await conn.query(`ALTER TABLE members ADD COLUMN document_number VARCHAR(50) NULL UNIQUE`);
  }

  const [memberNumberCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND COLUMN_NAME = 'membership_number'`,
    [DB_NAME]
  );
  if (memberNumberCol.length === 0) {
    // Step 1: add column as NULL to avoid duplicate '' default errors on existing rows
    await conn.query(`ALTER TABLE members ADD COLUMN membership_number VARCHAR(20) NULL`);
    // Step 2: backfill deterministic unique values for existing rows using id
    await conn.query(`UPDATE members SET membership_number = CONCAT('S', LPAD(id, 10, '0')) WHERE membership_number IS NULL OR membership_number = ''`);
    // Step 3: enforce NOT NULL and UNIQUE constraint
    await conn.query(`ALTER TABLE members MODIFY COLUMN membership_number VARCHAR(20) NOT NULL`);
    // Ensure unique index exists
    const [uniqueIdx] = await conn.query(
      `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'members' AND INDEX_NAME = 'membership_number'`,
      [DB_NAME]
    );
    if (uniqueIdx.length === 0) {
      await conn.query(`ALTER TABLE members ADD UNIQUE INDEX membership_number (membership_number)`);
    }
  }

  // 3) loans.returned_at
  const [loanReturnedAtCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'returned_at'`,
    [DB_NAME]
  );
  if (loanReturnedAtCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN returned_at DATE NULL`);
    // Add index if missing as well
    await conn.query(`ALTER TABLE loans ADD INDEX idx_loans_active (book_id, returned_at)`);
  }

  // 4) loans.start_date
  const [loanStartCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'start_date'`,
    [DB_NAME]
  );
  if (loanStartCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN start_date DATE NULL`);
    await conn.query(`UPDATE loans SET start_date = CURDATE() WHERE start_date IS NULL`);
    await conn.query(`ALTER TABLE loans MODIFY COLUMN start_date DATE NOT NULL`);
  }

  // 5) loans.due_date
  const [loanDueCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'due_date'`,
    [DB_NAME]
  );
  if (loanDueCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN due_date DATE NULL`);
    // if start_date exists, set due_date 14 days after start_date, else today + 14
    await conn.query(`UPDATE loans SET due_date = COALESCE(DATE_ADD(start_date, INTERVAL 14 DAY), DATE_ADD(CURDATE(), INTERVAL 14 DAY)) WHERE due_date IS NULL`);
    await conn.query(`ALTER TABLE loans MODIFY COLUMN due_date DATE NOT NULL`);
  }

  // 6) loans.damaged
  const [loanDamagedCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'damaged'`,
    [DB_NAME]
  );
  if (loanDamagedCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN damaged TINYINT(1) NOT NULL DEFAULT 0`);
  }

  // 7) loans.fine_amount
  const [loanFineCol] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'loans' AND COLUMN_NAME = 'fine_amount'`,
    [DB_NAME]
  );
  if (loanFineCol.length === 0) {
    await conn.query(`ALTER TABLE loans ADD COLUMN fine_amount DECIMAL(10,2) NULL DEFAULT 0`);
  }

  await conn.end();
}

export default pool;
