import openpyxl, glob, os, json, re

os.chdir(os.path.dirname(os.path.abspath(__file__)))
result = {}
for f in sorted(glob.glob('*.xlsx')):
    wb = openpyxl.load_workbook(f, read_only=True, data_only=True)
    ws = wb.active
    folios = []
    for row in ws.iter_rows(values_only=True):
        first = row[0]
        if isinstance(first, str) and re.match(r'^[A-Z]{4}-\d+$', first):
            folios.append(first)
    result[f] = folios
    wb.close()

out_path = os.path.join(
    os.environ['LOCALAPPDATA'],
    'Temp', 'claude',
    'c--Users-Luis-Gassier-Documents-GitHub-gravio-electron',
    '008a39a9-0aec-4c3e-8f5b-7c216e563d1f',
    'scratchpad', 'folios_excel.json'
)
with open(out_path, 'w', encoding='utf-8') as fh:
    json.dump(result, fh, ensure_ascii=False, indent=2)

for k, v in result.items():
    print(k, len(v), v[:3], '...', v[-3:] if v else [])
