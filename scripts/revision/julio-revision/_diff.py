import json, os

base = os.path.join(
    os.environ['LOCALAPPDATA'], 'Temp', 'claude',
    'c--Users-Luis-Gassier-Documents-GitHub-gravio-electron',
    '008a39a9-0aec-4c3e-8f5b-7c216e563d1f', 'scratchpad'
)

with open(os.path.join(base, 'folios_excel.json'), encoding='utf-8') as f:
    excel = json.load(f)

with open(os.path.join(base, 'db_folios.json'), encoding='utf-8') as f:
    db_folios = json.load(f)  # list of folio strings

prefix_map = {
    'PYJR': '1.- FOLIOS PARQUES Y JARDINES_JULIO 2026.xlsx',
    'CEAB': '2.- FOLIOS CENTRAL DE ABASTOS_JULIO 2026.xlsx',
    'AMOZ': '3.- FOLIOS AMOZOC_JULIO 2026.xlsx',
    'MCUA': '4.- FOLIOS CUAUTLANCINGO_JULIO 2026.xlsx',
    'MSAC': '5.- FOLIOS SAN ANDRÉS CHOLULA_JULIO 2026.xlsx',
    'MSPC': '6.- FOLIOS SAN PEDRO CHOLULA_JULIO 2026.xlsx',
    'MCOR': '7.- FOLIOS CORONANGO_JULIO 2026.xlsx',
    'MSCO': '8.- FOLIOS OCOYUCAN_JULIO 2026.xlsx',
}

db_by_prefix = {}
for folio in db_folios:
    prefix = folio.split('-')[0]
    db_by_prefix.setdefault(prefix, []).append(folio)

to_delete = {}
for prefix, fname in prefix_map.items():
    excel_set = set(excel[fname])
    db_list = sorted(db_by_prefix.get(prefix, []))
    missing = [f for f in db_list if f not in excel_set]
    to_delete[prefix] = missing
    print(f'{prefix}: db={len(db_list)} excel={len(excel_set)} to_delete={len(missing)}')

with open(os.path.join(base, 'to_delete.json'), 'w', encoding='utf-8') as f:
    json.dump(to_delete, f, ensure_ascii=False, indent=2)
