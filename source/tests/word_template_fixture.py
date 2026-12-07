"""A synthetic local template. The commission's uploaded document is never shipped."""
import sys
import base64
from io import BytesIO
from docx import Document
from docx.shared import Mm
from docx.enum.section import WD_SECTION_START, WD_ORIENT

doc = Document()
doc.add_heading('УМОВНИЙ НАВЧАЛЬНИЙ ЦЕНТР', 0)
doc.add_paragraph('Незмінна титульна сторінка та правила шаблону.')
doc.add_picture(BytesIO(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl8sAAAAASUVORK5CYII=')), width=Mm(10))
doc.add_paragraph('2.2.Загальна кількість питань — ' + (sys.argv[2] if len(sys.argv)>2 else '4') + '.')
section = doc.add_section(WD_SECTION_START.NEW_PAGE)
section.orientation = WD_ORIENT.LANDSCAPE
section.page_width, section.page_height = Mm(297), Mm(210)
doc.add_heading('ЕКЗАМЕНАЦІЙНА ВІДОМІСТЬ № 1', 1)
headers = ['№', 'В/ч', 'В/звання', 'ПІБ курсанта', 'Прав.', 'Неправ.', 'Результат, %', 'Підсумок', 'Примітка', 'Підпис']
table = doc.add_table(rows=21, cols=10)
table.style = 'Table Grid'
for i, value in enumerate(headers):
    table.rows[0].cells[i].text = value
for i, row in enumerate(table.rows[1:], 1):
    row.cells[0].text = str(i)
doc.add_paragraph('ПІДСУМКИ ТА РІШЕННЯ КОМІСІЇ')
doc.add_paragraph('До екзаменаційної відомості № 1')
doc.add_paragraph('Навчальна група №1 · Дата іспиту: __.__.2026')
doc.add_paragraph('За списком — 0; складали іспит — 0; відсутні — 0.')
doc.add_paragraph('Склали — 0; не склали — 0. Успішність групи — 0 %.')
doc.add_paragraph('Середній результат — 0 із 4 (0 %).')
doc.add_paragraph('Найвищий результат — 0/4 (0 %); найнижчий — 0/4 (0 %).')
doc.add_paragraph('Умовний підпис голови комісії — зберегти без змін.')
doc.save(sys.argv[1])
