// The Krishnagiri trip as recorded in the group's Excel workbook (Spend sheet + bet column).
// Names and item labels are changed for this public copy; the amounts and who shared what are the real test case.
export const names = ['Meera', 'Arjun', 'Zoya', 'Kabir', 'Rohan', 'Dev', 'Tara'];
export const members = names.map((name, i) => ({ id: 'm' + (i + 1), name }));
const id = (n) => 'm' + (names.indexOf(n) + 1);
const everyone = members.map((m) => ({ memberId: m.id, weight: 1 }));
const noMeeraZoya = everyone.filter((s) => s.memberId !== id('Meera') && s.memberId !== id('Zoya'));

const rows = [
  ['Sat Breakfast', 'Arjun', '1196', everyone],
  ['Tea & snacks', 'Arjun', '390', noMeeraZoya],
  ['Cap', 'Arjun', '140', [{ memberId: id('Meera'), weight: 1 }]],
  ['Drinks + mixers', 'Kabir', '2300', everyone],
  ['Blinkit Sat Breakfast', 'Kabir', '2088-169-179', everyone],
  ['Blinkit Sat Breakfast', 'Kabir', '742-390', everyone],
  ['Tea & snacks', 'Kabir', '390', noMeeraZoya],
  ['Food at Stay', 'Rohan', '3975', everyone],
  ['Stay', 'Meera', '5000', everyone],
  ['Stay', 'Rohan', '12500', everyone],
  ['Petrol', 'Rohan', '3300/2', everyone],
  ['Petrol', 'Dev', '3300/2', everyone],
  ['Dinner', 'Meera', '4715', everyone],
];

export const expenses = rows.map(([description, payer, expr, shares], i) => ({
  id: 'e' + String(i).padStart(2, '0'),
  date: '2026-09-19',
  description,
  paidBy: id(payer),
  expr,
  shares,
}));

export const transfers = [
  { id: 'x1', from: id('Rohan'), to: id('Tara'), kind: 'owes', amount: '1000', note: 'Bet on Meera & Dev' },
];

// Settlement sheet of the workbook, "Final" column (after the bet), in rupees with full float precision.
export const excelSettlement = [
  ['Tara', 'Rohan', 5167.142857142857 - 1000],
  ['Zoya', 'Rohan', 5011.142857142857],
  ['Dev', 'Meera', 3517.142857142857],
  ['Arjun', 'Rohan', 2779.5714285714294],
  ['Arjun', 'Meera', 661.5714285714275],
  ['Kabir', 'Meera', 385.1428571428569],
];
export const excelTotalRupees = 35998;
export const idOf = id;
