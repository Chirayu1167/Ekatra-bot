import { Router, type Response } from 'express';
import PDFDocument from 'pdfkit';
import type { Certificate, CertificateService } from '../services/certificate.service';

/**
 * pdfkit's built-in fonts only cover Latin-1. Names in other scripts get the HTML certificate
 * (any script renders in a browser) instead of a PDF with missing glyphs.
 */
export function pdfSupported(cert: Pick<Certificate, 'learnerName' | 'courseTitle'>): boolean {
  return /^[\u0020-\u007e\u00a0-\u00ff]*$/.test(`${cert.learnerName}${cert.courseTitle}`);
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const NOTE = 'This certificate records completion of the course. It is not an accreditation or assessment of mastery.';

function sendPdf(res: Response, cert: Certificate): void {
  res.status(200).type('application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="ekatra-certificate-${cert.code}.pdf"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 50 });
  doc.pipe(res);
  const w = doc.page.width;
  const h = doc.page.height;
  const BLUE = '#0056D2';
  const INK = '#0F1114';
  const MUTED = '#6A7380';
  doc.rect(28, 28, w - 56, h - 56).lineWidth(2.5).stroke(BLUE);
  doc.rect(38, 38, w - 76, h - 76).lineWidth(0.75).stroke('#CFE0FB');
  doc.font('Helvetica-Bold').fontSize(13).fillColor(BLUE).text('EKATRA', 0, 78, { align: 'center', characterSpacing: 4 });
  doc.font('Helvetica-Bold').fontSize(34).fillColor(INK).text('Certificate of Completion', 0, 110, { align: 'center' });
  doc.moveTo(w / 2 - 40, 162).lineTo(w / 2 + 40, 162).lineWidth(2).stroke(BLUE);
  doc.font('Helvetica').fontSize(14).fillColor(MUTED).text('This certifies that', 0, 190, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(30).fillColor(INK).text(cert.learnerName, 60, 218, { align: 'center', width: w - 120 });
  doc.font('Helvetica').fontSize(14).fillColor(MUTED).text('has completed the course', 0, 275, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(24).fillColor(BLUE).text(cert.courseTitle, 60, 303, { align: 'center', width: w - 120 });
  doc.font('Helvetica').fontSize(11.5).fillColor(MUTED).text(`Issued ${dateOf(cert.issuedAt)}  ·  Certificate ID ${cert.code}`, 0, 400, { align: 'center' });
  doc.fontSize(9).fillColor(MUTED).text(NOTE, 60, 440, { align: 'center', width: w - 120 });
  doc.end();
}

function sendHtml(res: Response, cert: Certificate): void {
  res.status(200).type('html');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Certificate – ${esc(cert.courseTitle)}</title>
<style>
:root{--blue:#0056D2;--ink:#0F1114;--muted:#6A7380;--line:#CFE0FB}
*{box-sizing:border-box}
body{font-family:'Source Sans 3',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#F0F6FF;margin:0;padding:24px;color:var(--ink);-webkit-font-smoothing:antialiased}
.c{max-width:780px;margin:0 auto;background:#fff;border:2px solid var(--blue);outline:1px solid var(--line);outline-offset:-10px;padding:56px 40px;text-align:center}
.b{font-size:13px;font-weight:800;letter-spacing:.3em;color:var(--blue)}
h1{font-family:Georgia,'Times New Roman',serif;font-size:34px;margin:12px 0 0}
.r{width:80px;height:2px;background:var(--blue);margin:20px auto 28px}
.l{color:var(--muted);font-size:15px}
.n{font-family:Georgia,'Times New Roman',serif;font-size:32px;font-weight:bold;margin:10px 0 18px}
.t{font-size:24px;font-weight:700;color:var(--blue);margin:10px 0}
.m{color:var(--muted);font-size:13px;margin-top:36px}.s{color:var(--muted);font-size:11px;margin-top:14px}
@media print{body{background:#fff;padding:0}.c{border-width:2px}}
@media(max-width:560px){.c{padding:40px 20px}h1{font-size:26px}.n{font-size:26px}}
</style></head><body><div class="c">
<div class="b">EKATRA</div><h1>Certificate of Completion</h1><div class="r"></div>
<div class="l">This certifies that</div><div class="n">${esc(cert.learnerName)}</div>
<div class="l">has completed the course</div><div class="t">${esc(cert.courseTitle)}</div>
<div class="m">Issued ${esc(dateOf(cert.issuedAt))} · Certificate ID ${esc(cert.code)}</div>
<div class="s">${esc(NOTE)}</div></div></body></html>`);
}

/** Public certificate pages. Access requires the signed, unguessable code from the learner's message. */
export function createCertificatesRouter(certs: CertificateService): Router {
  const router = Router();
  router.get('/:file', async (req, res) => {
    const file = String(req.params['file'] ?? '');
    const isPdf = file.toLowerCase().endsWith('.pdf');
    const cert = await certs.getByCode(isPdf ? file.slice(0, -4) : file);
    if (!cert) {
      res.status(404).type('text/plain').send('Certificate not found');
      return;
    }
    if (isPdf && pdfSupported(cert)) sendPdf(res, cert);
    else sendHtml(res, cert);
  });
  return router;
}
