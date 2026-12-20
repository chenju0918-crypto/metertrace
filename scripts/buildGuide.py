"""Generate an offline-friendly Jira fixture guide for GitHub Pages."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KIT = ROOT / 'judge-kit'
w = 'Replace interval meter MTR-9120 at Riverside Feeder 12'
s = 'Replace interval meter MTR-4821'
cases = [
    ('Field work order', '01', w, 'work-order-description.txt', 'MTR-9120_interval_reads.csv',
     'Hold', '2.151 kWh', '4 of 18 readings disputed',
     'Create a new test work item. Verify it, try 14:10 and then Match 14:00. The preview changes. The saved decision stays blocked.', ''),
    ('Missing readings', '02', w, 'work-order-description.txt', 'MTR-9120_missing_window.csv',
     'Hold', 'Unknown', '4 readings missing',
     'Create a second work item. Attach only the shorter file. The 14 remaining rows agree, but the 14:00–14:20 window is missing.', '#missing'),
    ('Correct the time', '03', w, 'work-order-description-corrected.txt', 'MTR-9120_interval_reads.csv',
     'Clear', '0.000 kWh', '18 of 18 readings match',
     'Return to the first work item. Keep its original attachment. Replace just the description, save and reload the work order. Re-verify against Jira to clear the stale decision.', ''),
    ('Industrial load', '04', 'Meter replacement at the steel plant', 'industrial-work-order.txt', 'industrial-actual-profile.csv',
     'Hold', '75.210 kWh', '2 of 96 readings disputed',
     'Create a new issue and attach this single-channel NEM12 example. Verify and zoom to the cutover. The switch is simulated. Only the energy values come from the UCI steel plant dataset.', '#industrial'),
    ('Half-hour file', '05', s, 'split-work-order.txt', 'MTR-4821_half_hour.csv',
     'Hold', 'Unknown', 'Switch inside one reading',
     'A 12:25 handover falls inside the 12:00–12:30 reading. The total of 2,411 Wh cannot establish the last five minutes. Try files A and B separately.', None),
    ('Five minutes A', '06', s, 'split-work-order-A.txt', 'MTR-4821_five_min_A.csv',
     'Hold', '411 Wh', '1 of 36 readings disputed',
     'Use a separate work item. The first 25 minutes contain 2,000 Wh. The remaining 411 Wh belong to the new register. Compare with B.', None),
    ('Five minutes B', '07', s, 'split-work-order-B.txt', 'MTR-4821_five_min_B.csv',
     'Hold', '911 Wh', '1 of 36 readings disputed',
     'Use a separate work item. The first 25 minutes contain 1,500 Wh. Every half-hour total agrees with A. The final five minutes contain 911 Wh.', None),
]


def generate():
    records = []
    for name, number, summary, ticket, attachment, gate, amount, result, task, demo in cases:
        text = (KIT / ticket).read_text(encoding="utf-8").strip()
        assert (KIT / attachment).is_file()
        records.append(dict(name=name, number=number, summary=summary, description=text, source=ticket,
                            attachment=attachment, gate=gate, amount=amount, result=result,
                            task=task, sample=demo))
    raw = json.dumps(records, ensure_ascii=False, indent=2).replace('<', r'\u003c')
    template = (ROOT / 'scripts' / 'guide.template.html').read_text(encoding="utf-8")
    assert template.count('/*FIXTURES*/[]') == 1
    result = template.replace('/*FIXTURES*/[]', raw)
    (KIT / 'index.html').write_text(result, encoding='utf-8', newline='\n')
    print(f"Generated judge-kit/index.html for {len(records)} examples")


if __name__ == '__main__':
    generate()
