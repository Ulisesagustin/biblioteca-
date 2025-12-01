import { Router } from 'express';
import pool from '../db.js';

const router = Router();

// Listado de préstamos
router.get('/', async (req, res) => {
  const [loans] = await pool.query(
    `SELECT l.id,
            DATE_FORMAT(l.start_date, '%Y-%m-%d') AS start_date,
            DATE_FORMAT(l.due_date, '%Y-%m-%d')   AS due_date,
            DATE_FORMAT(l.returned_at, '%Y-%m-%d') AS returned_at,
            l.damaged, l.fine_amount,
            b.title AS book_title,
            m.name AS member_name
     FROM loans l
     JOIN books b ON b.id = l.book_id
     JOIN members m ON m.id = l.member_id
     ORDER BY l.id DESC`
  );
  res.render('loans/list', { loans });
});

router.get('/new', async (req, res) => {
  const { ejemplar_id } = req.query;
  const today = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const tomorrowStr = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
  const [ejemplars] = await pool.query(
    `SELECT e.id, e.code, b.title, b.author
     FROM ejemplars e
     JOIN books b ON b.id = e.book_id
     WHERE e.status = 'disponible'
     ORDER BY b.title, e.code`
  );
  const [members] = await pool.query('SELECT * FROM members ORDER BY name');
  res.render('loans/new', { ejemplars, members, selectedEjemplarId: ejemplar_id ? Number(ejemplar_id) : null, today: todayStr, tomorrow: tomorrowStr, error: req.query.error || null });
});

router.post('/', async (req, res) => {
  const { ejemplar_id, member_id, start_date, due_date } = req.body;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[ej]] = await conn.query('SELECT id, book_id, status FROM ejemplars WHERE id = ? FOR UPDATE', [ejemplar_id]);
    if (!ej || ej.status !== 'disponible') {
      await conn.rollback();
      return res.status(400).send('El ejemplar no está disponible');
    }
    // Validación de fechas: start >= hoy, due > hoy y due >= start
    const today = new Date(); today.setHours(0,0,0,0);
    const s = new Date(start_date); s.setHours(0,0,0,0);
    const d = new Date(due_date); d.setHours(0,0,0,0);
    if (isNaN(s.getTime()) || isNaN(d.getTime())) {
      await conn.rollback();
      return res.redirect(`/loans/new?error=${encodeURIComponent('Fechas inválidas')}&ejemplar_id=${encodeURIComponent(ejemplar_id)}`);
    }
    if (s < today) {
      await conn.rollback();
      return res.redirect(`/loans/new?error=${encodeURIComponent('La fecha de inicio no puede ser en el pasado')}&ejemplar_id=${encodeURIComponent(ejemplar_id)}`);
    }
    if (d <= today) {
      await conn.rollback();
      return res.redirect(`/loans/new?error=${encodeURIComponent('La fecha de devolución debe ser posterior a hoy')}&ejemplar_id=${encodeURIComponent(ejemplar_id)}`);
    }
    if (d < s) {
      await conn.rollback();
      return res.redirect(`/loans/new?error=${encodeURIComponent('La fecha de devolución no puede ser anterior al inicio')}&ejemplar_id=${encodeURIComponent(ejemplar_id)}`);
    }
    await conn.query('INSERT INTO loans (book_id, ejemplar_id, member_id, start_date, due_date) VALUES (?, ?, ?, ?, ?)', [ej.book_id, ej.id, member_id, start_date, due_date]);
    await conn.query("UPDATE ejemplars SET status = 'prestado' WHERE id = ?", [ej.id]);
    await conn.commit();
    res.redirect('/');
  } catch (e) {
    await conn.rollback();
    res.status(400).send('Error');
  } finally {
    conn.release();
  }
});

router.post('/:id/return', async (req, res) => {
  const { id } = req.params;
  const { damaged, fine_amount, return_date } = req.body;
  const LATE_PER_DAY = Number(process.env.FINE_PER_DAY || 100); // multa por día de atraso
  const DAMAGE_FLAT = Number(process.env.FINE_DAMAGED || 2000); // multa por daño
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[loan]] = await conn.query('SELECT id, book_id, ejemplar_id, due_date FROM loans WHERE id = ? AND returned_at IS NULL FOR UPDATE', [id]);
    if (!loan) {
      await conn.rollback();
      return res.status(404).send('Préstamo no encontrado');
    }
    // calcular multa por atraso con la fecha de devolución real (por defecto hoy)
    const [[{ days_late }]] = await conn.query(
      "SELECT GREATEST(DATEDIFF(?, ?), 0) AS days_late",
      [return_date || new Date(), loan.due_date]
    );
    let totalFine = 0;
    if (fine_amount && !isNaN(Number(fine_amount))) {
      totalFine = Number(fine_amount);
    } else {
      totalFine += days_late * LATE_PER_DAY;
      if (damaged === 'on' || damaged === '1' || damaged === 1) {
        totalFine += DAMAGE_FLAT;
      }
    }

    await conn.query('UPDATE loans SET returned_at = COALESCE(?, CURRENT_DATE), damaged = ?, fine_amount = ? WHERE id = ?', [
      return_date || null,
      damaged === 'on' || damaged === '1' || damaged === 1 ? 1 : 0,
      totalFine,
      id,
    ]);
    if (totalFine > 0) {
      // Obtener member_id y book_id para registrar en fines
      const [[ctx]] = await conn.query('SELECT member_id, book_id FROM loans WHERE id = ?', [id]);
      await conn.query(
        'INSERT INTO fines (loan_id, member_id, book_id, amount, days_late, damaged, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, ctx.member_id || null, ctx.book_id || null, totalFine, days_late, (damaged === 'on' || damaged === '1' || damaged === 1 ? 1 : 0), null]
      );
    }
    if (loan.ejemplar_id) {
      await conn.query("UPDATE ejemplars SET status = 'disponible' WHERE id = ?", [loan.ejemplar_id]);
    }
    await conn.commit();
    res.redirect('/');
  } catch (e) {
    await conn.rollback();
    res.status(400).send('Error');
  } finally {
    conn.release();
  }
});

// Eliminar préstamo
router.post('/:id/delete', async (req, res) => {
  const { id } = req.params;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // Si está activo, liberar el libro
    const [[loan]] = await conn.query('SELECT id, book_id, ejemplar_id, returned_at FROM loans WHERE id = ? FOR UPDATE', [id]);
    if (!loan) {
      await conn.rollback();
      return res.status(404).send('Préstamo no encontrado');
    }
    if (loan.returned_at === null && loan.ejemplar_id) {
      await conn.query("UPDATE ejemplars SET status = 'disponible' WHERE id = ?", [loan.ejemplar_id]);
    }
    await conn.query('DELETE FROM loans WHERE id = ?', [id]);
    await conn.commit();
    res.redirect('/loans');
  } catch (e) {
    await conn.rollback();
    res.status(400).send('Error');
  } finally {
    conn.release();
  }
});

export default router;
