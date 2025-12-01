import { Router } from 'express';
import pool from '../db.js';

const router = Router();

router.get('/', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT b.id, b.title, b.author, b.isbn,
           COUNT(e.id) AS copies_total,
           SUM(CASE WHEN e.status = 'disponible' THEN 1 ELSE 0 END) AS copies_available
    FROM books b
    LEFT JOIN ejemplars e ON e.book_id = b.id
    GROUP BY b.id
    ORDER BY b.id DESC
  `);
  // derive status per book based on available copies
  const books = rows.map(r => ({
    ...r,
    status: (Number(r.copies_available || 0) > 0) ? 'disponible' : 'prestado'
  }));
  res.render('books/list', { books });
});

router.get('/new', (req, res) => {
  res.render('books/new');
});

router.post('/', async (req, res) => {
  const { title, author, isbn } = req.body;
  try {
    await pool.query('INSERT INTO books (title, author, isbn, status) VALUES (?, ?, ?, ?)', [title, author, isbn, 'disponible']);
    res.redirect('/books');
  } catch (e) {
    res.status(400).send('Error');
  }
});

// Delete an ejemplar (only if available and without loan history)
router.post('/:id/ejemplars/:ejemplarId/delete', async (req, res) => {
  const { id, ejemplarId } = req.params;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[ej]] = await conn.query('SELECT id, status FROM ejemplars WHERE id = ? AND book_id = ? FOR UPDATE', [ejemplarId, id]);
    if (!ej) {
      await conn.rollback();
      return res.status(404).send('Ejemplar no encontrado');
    }
    if (ej.status !== 'disponible') {
      await conn.rollback();
      return res.status(400).send('No se puede eliminar: el ejemplar está prestado');
    }
    const [[{ cnt }]] = await conn.query('SELECT COUNT(*) AS cnt FROM loans WHERE ejemplar_id = ?', [ejemplarId]);
    if (cnt > 0) {
      await conn.rollback();
      return res.status(400).send('No se puede eliminar: el ejemplar tiene historial de préstamos');
    }
    await conn.query('DELETE FROM ejemplars WHERE id = ?', [ejemplarId]);
    await conn.commit();
    res.redirect(`/books/${id}/ejemplars`);
  } catch (e) {
    await conn.rollback();
    res.status(400).send('Error');
  } finally {
    conn.release();
  }
});

// List ejemplars (copies) for a given book
router.get('/:id/ejemplars', async (req, res) => {
  const { id } = req.params;
  const [[book]] = await pool.query('SELECT id, title, author, isbn FROM books WHERE id = ?', [id]);
  if (!book) return res.status(404).send('Libro no encontrado');
  const [ejemplars] = await pool.query('SELECT id, code, status FROM ejemplars WHERE book_id = ? ORDER BY id', [id]);
  res.render('books/ejemplars', { book, ejemplars, error: req.query.error || null });
});

// Create a new ejemplar for the book
router.post('/:id/ejemplars', async (req, res) => {
  const { id } = req.params;
  const { code } = req.body;
  try {
    let finalCode = (code && code.trim()) ? code.trim() : null;
    if (!finalCode) {
      // Generar siguiente secuencia a partir del máximo sufijo existente para evitar colisiones
      const [rows] = await pool.query("SELECT code FROM ejemplars WHERE book_id = ? ORDER BY id", [id]);
      let maxSeq = 0;
      for (const r of rows) {
        const m = String(r.code || '').match(/EJ-\d{6}-(\d{2})/);
        if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
      }
      const next = String(maxSeq + 1).padStart(2, '0');
      finalCode = `EJ-${String(id).padStart(6, '0')}-${next}`;
    }
    await pool.query("INSERT INTO ejemplars (book_id, code, status) VALUES (?, ?, 'disponible')", [id, finalCode]);
    res.redirect(`/books/${id}/ejemplars`);
  } catch (e) {
    console.error('Error al crear ejemplar:', e);
    let msg = 'Error al crear ejemplar';
    if (e && e.code === 'ER_DUP_ENTRY') msg = 'Código de ejemplar duplicado';
    res.redirect(`/books/${id}/ejemplars?error=${encodeURIComponent(msg)}`);
  }
});

export default router;
