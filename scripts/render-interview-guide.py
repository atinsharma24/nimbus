"""Render the reviewed Markdown interview guide. Requires reportlab in an isolated env."""
from pathlib import Path
from html import escape
import re
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
root = Path(__file__).resolve().parents[1]
source = root / 'docs/Nimbus_Interview_Guide.md'
output = root / 'output/pdf/Nimbus_Interview_Guide.pdf'
output.parent.mkdir(parents=True, exist_ok=True)
styles = getSampleStyleSheet()
styles.add(ParagraphStyle(name='GuideBody', fontName='Helvetica', fontSize=10, leading=14, spaceAfter=8))
for name, size, leading in [('Heading1',21,25),('Heading2',15,19),('Heading3',11,15)]:
    styles[name].fontName='Helvetica-Bold'; styles[name].fontSize=size; styles[name].leading=leading
    styles[name].textColor=colors.HexColor('#16536b'); styles[name].spaceBefore=10; styles[name].spaceAfter=7
    styles[name].keepWithNext=True
story=[]
for block in source.read_text().split('\n\n'):
    block=block.strip()
    if not block: continue
    if block=='<!-- pagebreak -->': story.append(PageBreak());continue
    heading=re.match(r'^(#{1,3}) (.*)',block,re.S)
    body=heading.group(2) if heading else block
    body=escape(body).replace('\n',' ')
    body=re.sub(r'\*\*(.*?)\*\*',r'<b>\1</b>',body)
    story.append(Paragraph(body,styles['Heading'+str(len(heading.group(1)))] if heading else styles['GuideBody']))
def footer(canvas,doc):
    canvas.saveState();canvas.setFont('Helvetica',8);canvas.setFillColor(colors.HexColor('#607080'))
    canvas.drawString(42,27,'NIMBUS | Private portfolio interview guide | 31 December 2026')
    canvas.drawRightString(A4[0]-42,27,str(doc.page));canvas.restoreState()
SimpleDocTemplate(str(output),pagesize=A4,rightMargin=42,leftMargin=42,topMargin=38,bottomMargin=48,title='Nimbus Interview and Demo Guide',author='Atin Sharma').build(story,onFirstPage=footer,onLaterPages=footer)
print(output)
