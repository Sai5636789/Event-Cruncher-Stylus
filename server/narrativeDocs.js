// The hand-in files of a narrative: an editable Word document and a PDF, each with the title, every section's heading,
// its picture and its paragraphs, and a footer naming the version. The picture descriptions are prompts for the image
// service (English), so they are only the pictures' alt text, not captions. Pictures are { data, type: 'jpg'|'png', width, height }.
const { Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, AlignmentType, Footer, PageNumber } = require('docx');
const PDFDocument = require('pdfkit');

const footerText = meta => `${meta.title} · version ${meta.version} · made with ECS`;
const scaled = (picture, maxWidth, maxHeight) => {
    const ratio = Math.min(maxWidth / picture.width, maxHeight / picture.height, 1.5);
    return { width: Math.round(picture.width * ratio), height: Math.round(picture.height * ratio) };
};

// Word: real headings and paragraphs, so the students can keep editing it.
async function toDocx(narrative, pictures, meta) {
    const children = [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(narrative.title)] })];
    for (const section of narrative.sections) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true, children: [new TextRun(section.heading)] }));   // a heading stays with its picture or text
        const picture = pictures.get(section.id);
        if (picture) {
            children.push(new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 120, after: 200 },
                children: [new ImageRun({ type: picture.type, data: picture.data, transformation: scaled(picture, 600, 340), altText: { name: section.heading, title: section.heading, description: section.picture || section.heading } })] }));
        }
        for (const text of section.paragraphs) children.push(new Paragraph({ spacing: { after: 160, line: 300 }, children: [new TextRun({ text, size: 23 })] }));
    }
    const document = new Document({
        creator: 'ECS', title: narrative.title, description: footerText(meta),
        styles: { default: { document: { run: { font: 'Calibri' } } } },
        sections: [{ footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: footerText(meta) + ' · page ', size: 16, color: '777777' }), new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '777777' })] })] }) }, children }],
    });
    return Packer.toBuffer(document);
}

// PDF: the same content, laid out on A4 for reading and handing in.
function toPdf(narrative, pictures, meta) {
    return new Promise((resolve, reject) => {
        const pdf = new PDFDocument({ size: 'A4', margins: { top: 64, bottom: 64, left: 64, right: 64 }, bufferPages: true, info: { Title: narrative.title, Creator: 'ECS', Subject: footerText(meta) } });
        const chunks = [];
        pdf.on('data', chunk => chunks.push(chunk)); pdf.on('end', () => resolve(Buffer.concat(chunks))); pdf.on('error', reject);
        const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
        const bottom = () => pdf.page.height - pdf.page.margins.bottom;
        pdf.font('Helvetica-Bold').fontSize(22).fillColor('#1f2937').text(narrative.title, { align: 'center' });
        pdf.moveDown(1);
        for (const section of narrative.sections) {
            // A heading is never left alone at the foot of a page: it starts a new page unless its picture (or a few lines) fits under it.
            const picture = pictures.get(section.id), size = picture && scaled(picture, width, 280);
            if (pdf.y + 30 + (size ? size.height + 12 : 0) + 50 > bottom()) pdf.addPage();
            pdf.font('Helvetica-Bold').fontSize(15).fillColor('#1f2937').text(section.heading);
            pdf.moveDown(0.4);
            if (picture) {
                pdf.image(picture.data, pdf.page.margins.left + (width - size.width) / 2, pdf.y, size);
                pdf.y += size.height + 12;
            }
            pdf.font('Helvetica').fontSize(11.5).fillColor('#111827');
            for (const text of section.paragraphs) { pdf.text(text, { align: 'justify', lineGap: 2.5 }); pdf.moveDown(0.6); }
            pdf.moveDown(0.4);
        }
        // The footer on every page, once the pages are known.
        const range = pdf.bufferedPageRange();
        for (let i = range.start; i < range.start + range.count; i++) {
            pdf.switchToPage(i);
            const margin = pdf.page.margins.bottom; pdf.page.margins.bottom = 0;
            pdf.font('Helvetica').fontSize(8).fillColor('#777777').text(`${footerText(meta)} · page ${i + 1} of ${range.count}`, pdf.page.margins.left, pdf.page.height - 40, { width, align: 'center' });
            pdf.page.margins.bottom = margin;
        }
        pdf.end();
    });
}

module.exports = { toDocx, toPdf };
