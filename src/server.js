import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import expressLayouts from 'express-ejs-layouts';
import booksRouter from './routes/books.js';
import membersRouter from './routes/members.js';
import loansRouter from './routes/loans.js';
import pool, { initDb } from './db.js';

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layout');

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/', async (req, res) => {
  try {
    const [[counts]] = await pool.query(
      `SELECT 
        (SELECT COUNT(*) FROM books) AS books,
        (SELECT COUNT(*) FROM members) AS members,
        (SELECT COUNT(*) FROM loans WHERE returned_at IS NULL) AS active_loans`
    );
    const [loans] = await pool.query(
      `SELECT l.id,
              DATE_FORMAT(l.start_date, '%Y-%m-%d') AS start_date,
              DATE_FORMAT(l.due_date, '%Y-%m-%d')   AS due_date,
              b.title AS book_title, m.name AS member_name,
              e.code AS ejemplar_code
       FROM loans l
       JOIN books b ON b.id = l.book_id
       JOIN members m ON m.id = l.member_id
       LEFT JOIN ejemplars e ON e.id = l.ejemplar_id
       WHERE l.returned_at IS NULL
       ORDER BY l.id DESC`
    );
    res.render('index', { counts, loans });
  } catch (e) {
    console.error('Error en GET /:', e);
    res.status(500).send('Error');
  }
});

app.use('/books', booksRouter);
app.use('/members', membersRouter);
app.use('/loans', loansRouter);

const PORT = process.env.PORT || 3000;

await initDb();
app.listen(PORT, () => {
  console.log(`Servidor escuchando en http://localhost:${PORT}`);
});
