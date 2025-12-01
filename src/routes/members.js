import { Router } from 'express';
import pool from '../db.js';

const router = Router();

// 🔹 Listar todos los socios
router.get('/', async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM members ORDER BY id DESC');
  res.render('members/list', { members: rows });
});

// 🔹 Mostrar formulario para crear nuevo socio
router.get('/new', (req, res) => {
  res.render('members/new', {
    name: '',
    document_number: '',
    error: null,
    success: null
  });
});

// 🔹 Crear un nuevo socio
router.post('/', async (req, res) => {
  const { name, document_number } = req.body;
  try {
    const [[exists]] = await pool.query(
      'SELECT id FROM members WHERE document_number = ?',
      [document_number]
    );

    if (exists) {
  return res.render('members/new', {
    error: 'Inscripción rechazada (Socio existente)',
    name,
    document_number,
    success: null
  });
}

    const membership_number =
      'S' +
      Date.now().toString().slice(-8) +
      Math.floor(Math.random() * 900 + 100).toString();

    await pool.query(
      'INSERT INTO members (name, document_number, membership_number) VALUES (?, ?, ?)',
      [name, document_number, membership_number]
    );

    res.redirect('/members');
  } catch (e) {
    console.error('Error al crear socio:', e);
    const msg = e?.sqlMessage || 'Error al crear socio';
    res.render('members/new', {
      error: msg,
      name,
      document_number,
      success: null
    });
  }
});

export default router;

