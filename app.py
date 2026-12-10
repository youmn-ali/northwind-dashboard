from flask import Flask, render_template, jsonify
import psycopg2
import pandas as pd
from pathlib import Path
import re
import os

# Optional: load values from a .env file if python-dotenv is installed
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    print("WARNING: python-dotenv is not installed, so your .env file is ignored. "
          "Run: pip install -r requirements.txt")

app = Flask(__name__)

# =========================
# 1. Database Connection
# =========================
# Values come from environment variables (or a .env file).
# Put your real values in a .env file (see .env.example). Never commit it.
DB_CONFIG = {
    "host": os.environ.get("DB_HOST", "localhost"),
    "database": os.environ.get("DB_NAME", "my_db"),
    "user": os.environ.get("DB_USER", "postgres"),
    "password": os.environ.get("DB_PASSWORD", ""),
    "port": os.environ.get("DB_PORT", "5432"),
}

OUTPUT_FOLDER = Path("cleaned_data")

if not DB_CONFIG["password"]:
    print("WARNING: DB_PASSWORD is empty. Create a .env file next to app.py "
          "(copy .env.example) and set DB_PASSWORD.")


def get_connection():
    """Open a connection to the PostgreSQL database."""
    return psycopg2.connect(**DB_CONFIG)


# =========================
# 2. Get Database Tables
# =========================
def get_table_names(conn):
    """Return all user-created tables in the public schema."""
    query = """
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name;
    """
    with conn.cursor() as cur:
        cur.execute(query)
        return [row[0] for row in cur.fetchall()]


# =========================
# 3. Get Required Columns
# =========================
def get_required_columns(conn, table_name):
    """
    Find columns marked NOT NULL in PostgreSQL.
    We only remove rows missing these required values.
    Optional NULL values are preserved.
    """
    query = """
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = %s
          AND is_nullable = 'NO'
        ORDER BY ordinal_position;
    """
    with conn.cursor() as cur:
        cur.execute(query, (table_name,))
        return [row[0] for row in cur.fetchall()]


def quote_identifier(identifier):
    """Safely quote a PostgreSQL table identifier."""
    return '"' + identifier.replace('"', '""') + '"'


# =========================
# 4. Load Table into Pandas
# =========================
def load_table(conn, table_name):
    query = f"SELECT * FROM public.{quote_identifier(table_name)};"
    return pd.read_sql_query(query, conn)


# =========================
# 5. Data Quality Checks
# =========================
def check_invalid_values(table_name, df):
    """Check common Northwind numeric/date validation rules."""
    issues = []

    numeric_rules = {
        "products": {
            "unit_price": "negative",
            "units_in_stock": "negative",
            "units_on_order": "negative",
            "reorder_level": "negative"
        },
        "order_details": {
            "unit_price": "negative",
            "quantity": "zero_or_negative"
        },
        "orders": {
            "freight": "negative"
        }
    }

    table_rules = numeric_rules.get(table_name.lower(), {})

    for column, rule in table_rules.items():
        if column not in df.columns:
            continue

        values = pd.to_numeric(df[column], errors="coerce")

        if rule == "negative":
            count = int((values < 0).sum())
            if count:
                issues.append({
                    "column": column,
                    "issue": "Negative values",
                    "count": count
                })

        elif rule == "zero_or_negative":
            count = int((values <= 0).sum())
            if count:
                issues.append({
                    "column": column,
                    "issue": "Zero or negative values",
                    "count": count
                })

    if table_name.lower() == "order_details" and "discount" in df.columns:
        discount = pd.to_numeric(df["discount"], errors="coerce")
        count = int(((discount < 0) | (discount > 1)).sum())
        if count:
            issues.append({
                "column": "discount",
                "issue": "Discount outside the 0 to 1 range",
                "count": count
            })

    if table_name.lower() == "orders":
        if {"order_date", "required_date"}.issubset(df.columns):
            order_date = pd.to_datetime(df["order_date"], errors="coerce")
            required_date = pd.to_datetime(df["required_date"], errors="coerce")
            count = int((order_date > required_date).sum())
            if count:
                issues.append({
                    "column": "order_date / required_date",
                    "issue": "Order date is later than required date",
                    "count": count
                })

    if table_name.lower() == "employees":
        if {"birth_date", "hire_date"}.issubset(df.columns):
            birth_date = pd.to_datetime(df["birth_date"], errors="coerce")
            hire_date = pd.to_datetime(df["hire_date"], errors="coerce")
            count = int((birth_date > hire_date).sum())
            if count:
                issues.append({
                    "column": "birth_date / hire_date",
                    "issue": "Birth date is later than hire date",
                    "count": count
                })

    return issues


# =========================
# 6. Build Cleaning Report
# =========================
def build_cleaning_report():
    """
    Audit every public table and prepare cleaned copies in memory.
    Cleaning rules:
      - Remove exact duplicate rows.
      - Remove rows missing values in database NOT NULL columns.
      - Keep optional NULL values.
      - Do not change or delete original database records.
    """
    conn = get_connection()
    report = []
    cleaned_tables = {}

    try:
        table_names = get_table_names(conn)

        for table_name in table_names:
            df = load_table(conn, table_name)
            required_columns = get_required_columns(conn, table_name)

            original_rows = len(df)
            missing_before = int(df.isna().sum().sum())
            duplicate_rows = int(df.duplicated().sum())

            # Remove rows missing required NOT NULL fields only.
            if required_columns:
                available_required = [
                    col for col in required_columns if col in df.columns
                ]
                rows_before_required = len(df)
                df = df.dropna(subset=available_required)
                missing_required_removed = rows_before_required - len(df)
            else:
                missing_required_removed = 0

            # Remove exact duplicate records.
            rows_before_duplicates = len(df)
            df = df.drop_duplicates()
            duplicates_removed = rows_before_duplicates - len(df)

            cleaned_tables[table_name] = df

            report.append({
                "table": table_name,
                "original_rows": original_rows,
                "cleaned_rows": len(df),
                "columns": len(df.columns),
                "missing_values_before": missing_before,
                "required_null_rows_removed": missing_required_removed,
                "duplicate_rows_found": duplicate_rows,
                "duplicate_rows_removed": duplicates_removed,
                "missing_values_after": int(df.isna().sum().sum()),
                "invalid_values": check_invalid_values(table_name, df)
            })

        return report, cleaned_tables

    finally:
        conn.close()


# =========================
# 7. Save Cleaned CSV Files
# =========================
def save_cleaned_tables(cleaned_tables):
    """Save cleaned copies as CSV files; original PostgreSQL tables stay unchanged."""
    OUTPUT_FOLDER.mkdir(parents=True, exist_ok=True)
    saved_files = []

    for table_name, df in cleaned_tables.items():
        # Table names originate from PostgreSQL metadata; sanitize file names.
        safe_name = re.sub(r"[^A-Za-z0-9_-]", "_", table_name)
        file_path = OUTPUT_FOLDER / f"{safe_name}_cleaned.csv"
        df.to_csv(file_path, index=False, encoding="utf-8-sig")
        saved_files.append(str(file_path))

    return saved_files


# =========================
# 8. Flask Routes
# =========================
@app.route("/")
def home():
    return render_template("index.html")


@app.route("/api/cleaning-report", methods=["GET"])
def cleaning_report():
    """Inspect all tables and return a cleaning report without saving changes."""
    try:
        report, _ = build_cleaning_report()
        return jsonify({
            "status": "success",
            "message": "Cleaning inspection completed. Original database was not changed.",
            "tables": report
        })
    except Exception as error:
        return api_error(error)


@app.route("/api/run-cleaning", methods=["POST"])
def run_cleaning():
    """
    Create cleaned CSV copies.
    This does NOT DELETE or UPDATE anything in PostgreSQL.
    """
    try:
        report, cleaned_tables = build_cleaning_report()
        saved_files = save_cleaned_tables(cleaned_tables)

        return jsonify({
            "status": "success",
            "message": "Cleaned CSV copies were created. Original database was not changed.",
            "tables": report,
            "saved_files": saved_files
        })
    except Exception as error:
        return api_error(error)


@app.route("/api/test", methods=["GET"])
def test_connection():
    try:
        conn = get_connection()
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM orders;")
            total_orders = cur.fetchone()[0]
        conn.close()

        return jsonify({
            "status": "success",
            "database": DB_CONFIG["database"],
            "total_orders": total_orders
        })
    except Exception as error:
        return api_error(error)


# =========================
# 9. Dashboard API Helpers
# =========================
from decimal import Decimal
from psycopg2.extras import RealDictCursor


def _clean(value):
    """Convert Decimal to float so JSON numbers stay numbers (Flask turns Decimal into strings)."""
    if isinstance(value, Decimal):
        return float(value)
    return value


def query_db(sql, params=None, one=False):
    """
    Run a SELECT and return dict rows.
    IMPORTANT: params defaults to None, not (). Passing an empty tuple makes psycopg2
    treat every literal % in the SQL as a placeholder -> 'tuple index out of range'.
    """
    conn = get_connection()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = [{k: _clean(v) for k, v in row.items()} for row in cur.fetchall()]
        return (rows[0] if rows else {}) if one else rows
    finally:
        conn.close()


REVENUE = "(od.unit_price * od.quantity * (1 - od.discount))"


def api_error(error):
    """Log the full traceback in the terminal and return a readable message to the page."""
    app.logger.exception("API error")

    body = {"status": "error", "message": str(error).strip()}

    if isinstance(error, psycopg2.OperationalError):
        body["hint"] = (
            "Cannot connect to PostgreSQL. Check DB_HOST, DB_PORT, DB_NAME, DB_USER "
            "and DB_PASSWORD in your .env file, and make sure PostgreSQL is running."
        )

    return jsonify(body), 500


def get_monthly_revenue():
    return query_db(f"""
        SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
               ROUND(SUM({REVENUE})::numeric, 2) AS revenue
        FROM orders o
        JOIN order_details od ON od.order_id = o.order_id
        GROUP BY 1 ORDER BY 1
    """)


def get_category_revenue():
    return query_db(f"""
        SELECT c.category_name,
               ROUND(SUM({REVENUE})::numeric, 2) AS revenue
        FROM order_details od
        JOIN products p   ON p.product_id = od.product_id
        JOIN categories c ON c.category_id = p.category_id
        GROUP BY c.category_name
        ORDER BY revenue DESC
    """)


# =========================
# 10. Dashboard API Routes
# =========================
@app.route("/api/overview")
def overview():
    try:
        data = query_db(f"""
            SELECT
                (SELECT COALESCE(SUM({REVENUE}), 0) FROM order_details od) AS total_revenue,
                (SELECT COUNT(*) FROM orders)       AS total_orders,
                (SELECT COUNT(*) FROM customers)    AS total_customers,
                (SELECT COUNT(*) FROM products)     AS total_products,
                (SELECT COUNT(*) FROM categories)   AS total_categories,
                (SELECT COUNT(*) FROM employees)    AS total_employees,
                (SELECT COUNT(*) FROM suppliers)    AS total_suppliers
        """, one=True)
        data["average_order_value"] = (
            data["total_revenue"] / data["total_orders"] if data["total_orders"] else 0
        )
        data["monthly_revenue"] = get_monthly_revenue()
        data["category_revenue"] = get_category_revenue()
        return jsonify(data)
    except Exception as error:
        return api_error(error)


@app.route("/api/sales-analysis")
def sales_analysis():
    try:
        monthly_revenue = get_monthly_revenue()
        category_revenue = get_category_revenue()

        discount_analysis = query_db(f"""
            SELECT CASE
                       WHEN od.discount = 0    THEN 'No discount'
                       WHEN od.discount <= 0.10 THEN 'Up to 10 pct'
                       WHEN od.discount <= 0.20 THEN '11 to 20 pct'
                       ELSE 'Over 20 pct'
                   END AS discount_group,
                   SUM(od.quantity) AS units_sold,
                   ROUND(SUM({REVENUE})::numeric, 2) AS revenue
            FROM order_details od
            GROUP BY 1
            ORDER BY MIN(od.discount)
        """)

        monthly_aov = query_db(f"""
            SELECT month, ROUND((revenue / orders)::numeric, 2) AS average_order_value
            FROM (
                SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
                       SUM({REVENUE}) AS revenue,
                       COUNT(DISTINCT o.order_id) AS orders
                FROM orders o
                JOIN order_details od ON od.order_id = o.order_id
                GROUP BY 1
            ) m
            ORDER BY month
        """)

        return jsonify({
            "monthly_revenue": monthly_revenue,
            "category_revenue": category_revenue,
            "discount_analysis": discount_analysis,
            "monthly_aov": monthly_aov,
        })
    except Exception as error:
        return api_error(error)


@app.route("/api/customer-analysis")
def customer_analysis():
    try:
        customer_types = query_db("""
            SELECT CASE WHEN order_count > 1 THEN 'Repeat customers'
                        ELSE 'One-time customers' END AS customer_type,
                   COUNT(*) AS total_customers
            FROM (
                SELECT customer_id, COUNT(*) AS order_count
                FROM orders GROUP BY customer_id
            ) t
            GROUP BY 1
            ORDER BY 1 DESC
        """)

        concentration = query_db(f"""
            WITH cust AS (
                SELECT o.customer_id, SUM({REVENUE}) AS revenue
                FROM orders o
                JOIN order_details od ON od.order_id = o.order_id
                GROUP BY o.customer_id
            ),
            ranked AS (
                SELECT revenue, ROW_NUMBER() OVER (ORDER BY revenue DESC) AS rnk FROM cust
            )
            SELECT CASE WHEN rnk <= 10 THEN 'Top 10 customers'
                        WHEN rnk <= 30 THEN 'Next 20 customers'
                        ELSE 'All other customers' END AS customer_group,
                   ROUND((100.0 * SUM(revenue) / (SELECT SUM(revenue) FROM cust))::numeric, 2)
                       AS revenue_percentage
            FROM ranked
            GROUP BY 1
            ORDER BY MIN(rnk)
        """)

        top_customers = query_db(f"""
            SELECT c.company_name, c.country,
                   ROUND(SUM({REVENUE})::numeric, 2) AS revenue
            FROM customers c
            JOIN orders o ON o.customer_id = c.customer_id
            JOIN order_details od ON od.order_id = o.order_id
            GROUP BY c.company_name, c.country
            ORDER BY revenue DESC
            LIMIT 10
        """)

        return jsonify({
            "customer_types": customer_types,
            "concentration": concentration,
            "top_customers": top_customers,
        })
    except Exception as error:
        return api_error(error)


@app.route("/api/product-analysis")
def product_analysis():
    try:
        top_products = query_db("""
            SELECT p.product_name, SUM(od.quantity) AS units_sold
            FROM order_details od
            JOIN products p ON p.product_id = od.product_id
            GROUP BY p.product_name
            ORDER BY units_sold DESC
            LIMIT 10
        """)

        stock_status = query_db("""
            SELECT CASE
                       WHEN discontinued::int = 1 THEN 'Discontinued'
                       WHEN units_in_stock = 0 THEN 'Out of stock'
                       WHEN units_in_stock <= reorder_level THEN 'Low stock'
                       ELSE 'In stock'
                   END AS stock_status,
                   COUNT(*) AS total_products
            FROM products
            GROUP BY 1
            ORDER BY total_products DESC
        """)

        low_stock = query_db("""
            SELECT product_name, units_in_stock, reorder_level, units_on_order
            FROM products
            WHERE discontinued::int = 0
              AND (units_in_stock = 0 OR (reorder_level > 0 AND units_in_stock <= reorder_level))
            ORDER BY units_in_stock, product_name
        """)

        discontinued = query_db("""
            SELECT product_name, units_in_stock, units_on_order
            FROM products
            WHERE discontinued::int = 1
            ORDER BY product_name
        """)

        return jsonify({
            "top_products": top_products,
            "stock_status": stock_status,
            "low_stock": low_stock,
            "discontinued": discontinued,
        })
    except Exception as error:
        return api_error(error)


@app.route("/api/shipping-analysis")
def shipping_analysis():
    try:
        shipper_performance = query_db("""
            SELECT s.company_name AS shipper,
                   COUNT(o.order_id) AS total_orders,
                   ROUND(AVG(o.shipped_date::date - o.order_date::date)::numeric, 1)
                       AS average_shipping_days
            FROM shippers s
            LEFT JOIN orders o ON o.ship_via = s.shipper_id
            GROUP BY s.company_name
            ORDER BY total_orders DESC
        """)

        shipping_status = query_db("""
            SELECT CASE
                       WHEN shipped_date IS NULL THEN 'Not shipped'
                       WHEN shipped_date <= required_date THEN 'On time'
                       ELSE 'Late'
                   END AS shipping_status,
                   COUNT(*) AS total_orders
            FROM orders
            GROUP BY 1
            ORDER BY total_orders DESC
        """)

        processing_time = [
            {"shipper": r["shipper"], "average_days": r["average_shipping_days"] or 0}
            for r in shipper_performance
        ]

        return jsonify({
            "shipper_performance": shipper_performance,
            "shipping_status": shipping_status,
            "processing_time": processing_time,
        })
    except Exception as error:
        return api_error(error)


if __name__ == "__main__":
    app.run(debug=os.environ.get("FLASK_DEBUG", "0") == "1")
