import sys
from zipfile import ZipFile
from lxml import etree
from docx import Document
from docx.enum.section import WD_ORIENT

for index, filename in enumerate(sys.argv[1:]):
    with ZipFile(filename) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == 6
        for part in archive.namelist():
            etree.fromstring(archive.read(part))
        raw = archive.read('word/document.xml').decode()
        assert '<w:tblHeader/>' in raw and '<w:cantSplit/>' in raw
        assert 'TargetMode="External"' not in ''.join(archive.read(p).decode() for p in archive.namelist())
    doc = Document(filename)
    assert doc.sections[0].orientation == WD_ORIENT.LANDSCAPE
    assert len(doc.tables) == 1
    assert len(doc.tables[0].columns) == 10
    assert len(doc.tables[0].rows) == (21 if index == 0 else 5)
    assert doc.tables[0].cell(0, 3).text == 'ПІБ курсанта'
    assert doc.tables[0].cell(0, 9).text == 'Підпис'
    paragraphs = '\n'.join(p.text for p in doc.paragraphs)
    assert ('40,45 із 50 (80,9 %)' if index == 0 else '34,5 із 50 (69 %)') in paragraphs
    assert ('Склали — 16; не склали — 4' if index == 0 else 'Склали — 2; не склали — 2') in paragraphs
    assert ('80 %' if index == 0 else '50 %') in paragraphs
    assert 'Голова комісії' in paragraphs
    assert 'Член комісії / інструктор' in paragraphs
    assert doc.sections[0].page_width.twips == 16838
    assert doc.sections[0].page_height.twips == 11906
print('Word documents independently validated')
