# Northwind Analytics

An end-to-end business dashboard built on the classic **Northwind** database.
It turns raw PostgreSQL tables into answers about revenue, customers, products and shipping,
and includes a data quality tool that audits every table and exports cleaned CSV files.

Built as part of the **NTI Hire Ready** program.

<!-- Add a screenshot of your own dashboard here:
![Overview](docs/overview.png)
-->

## Features

- **Overview**: total revenue, orders, average order value, monthly revenue trend, revenue by category
- **Customers**: repeat vs one-time buyers, revenue concentration, top 10 customers
- **Sales**: monthly revenue, category revenue, discount impact, average order value trend
- **Products**: top sellers, inventory status, low-stock and discontinued product lists
- **Shipping**: orders per shipper, on-time vs late deliveries, average processing time
- **Data quality**: audits every table, flags invalid values, and creates cleaned CSV copies
  without changing the original database
- **CSV export** on every table, manual refresh, connection status and last-updated time

## Tech stack

| Layer | Tools |
|---|---|
| Database | PostgreSQL |
| Backend | Python, Flask, psycopg2, pandas |
| Frontend | HTML, CSS, JavaScript, Chart.js |

## Getting started

### 1. Requirements

- Python 3.10 or newer
- PostgreSQL with a Northwind database loaded (a PostgreSQL version with snake_case columns,
  for example `order_details.unit_price`)

### 2. Install

```bash
git clone https://github.com/<your-username>/northwind-dashboard.git
cd northwind-dashboard

python -m venv venv
venv\Scripts\activate          # Windows
# source venv/bin/activate     # macOS / Linux

pip install -r requirements.txt
```

### 3. Configure the database

Copy `.env.example` to `.env` and fill in your values:

```
DB_HOST=localhost
DB_NAME=my_db
DB_USER=postgres
DB_PASSWORD=your_password
DB_PORT=5432
```

### 4. Run

```bash
python app.py
```

Open http://127.0.0.1:5000

Set `FLASK_DEBUG=1` in `.env` while developing to enable auto-reload.

## API

| Endpoint | Description |
|---|---|
| `GET /api/overview` | KPIs, monthly revenue, revenue by category |
| `GET /api/customer-analysis` | Customer types, concentration, top customers |
| `GET /api/sales-analysis` | Monthly revenue, categories, discounts, average order value |
| `GET /api/product-analysis` | Top products, stock status, low stock, discontinued |
| `GET /api/shipping-analysis` | Shipper performance, delivery status, processing time |
| `GET /api/cleaning-report` | Data quality audit of every table (read-only) |
| `POST /api/run-cleaning` | Creates cleaned CSV files in `cleaned_data/` |
| `GET /api/test` | Database connection check |

## Data quality rules

- Removes exact duplicate rows and rows missing a value in a `NOT NULL` column
- Keeps optional `NULL` values
- Flags negative prices, stock and freight, zero or negative quantities,
  discounts outside 0 to 1, orders dated after their required date,
  and employees hired before they were born
- The original database is never modified

## Project structure

```
northwind-dashboard/
├── app.py              Flask app and API routes
├── templates/
│   └── index.html      Dashboard page
├── static/
│   ├── style.css       Styling
│   └── script.js       Charts, tables and interactions
├── requirements.txt
├── .env.example        Template for database settings
└── .gitignore
```

## What I learned

- Writing SQL that answers business questions, not just returns rows
- Designing a small REST API that feeds every chart
- Handling real-world data issues: duplicates, missing values and invalid ranges
- Turning raw tables into a layout a manager can read in seconds
