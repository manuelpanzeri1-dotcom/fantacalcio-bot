from openpyxl import Workbook
from openpyxl.styles import PatternFill

workbook = Workbook()
sheet = workbook.active
sheet.title = "Rose"
sheet.append(["Squadra", "Giocatore", "Ruolo", "Prezzo"])

players = [
    ("Super Barciolona", "Sommer", "F7DEAD", 10),
    ("Super Barciolona", "Theate", "A5C48D", 12),
    ("Super Barciolona", "Fazzini", "7CA8F0", 8),
    ("Super Barciolona", "Lautaro", "E48997", 30),
]
for row_number, (team, player, color, price) in enumerate(players, start=2):
    sheet.cell(row=row_number, column=1, value=team)
    sheet.cell(row=row_number, column=2, value=player)
    role_cell = sheet.cell(row=row_number, column=3, value=None)
    role_cell.fill = PatternFill(fill_type="solid", fgColor="FF" + color)
    sheet.cell(row=row_number, column=4, value=price)

workbook.save("/tmp/fantahub-leghe-styled.xlsx")
print("Created styled Leghe XLSX fixture.")
