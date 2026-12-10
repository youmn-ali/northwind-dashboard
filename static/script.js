
// =====================================
// Dashboard Configuration
// =====================================

const chartInstances = {};

if (typeof Chart !== "undefined") {
    Chart.defaults.font.family = "Figtree, 'Segoe UI', sans-serif";
    Chart.defaults.color = "#5B6D75";

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        Chart.defaults.animation = false;
    }
}

const colors = {
    ink: "#10252E",
    fjord: "#2F6F8F",
    saffron: "#F0A92E",
    kelp: "#2E7D6B",
    paprika: "#CF4F36",
    plum: "#7A4E7E",
    sand: "#D9C7A3",
    sky: "#8DB8CC",
    grey: "#9AA7AD",

    // Older names kept so any remaining chart code keeps working
    navy: "#10252E",
    steel: "#2F6F8F",
    rose: "#F0A92E",
    mauve: "#D9C7A3",
    blush: "#EDF2F3",
    blue: "#8DB8CC",
    purple: "#7A4E7E"
};

// Colour carries meaning: green is good, red is a problem, amber is a warning
const statusColors = {
    "Repeat customers": colors.fjord,
    "One-time customers": colors.saffron,
    "In stock": colors.kelp,
    "Low stock": colors.saffron,
    "Out of stock": colors.paprika,
    "Discontinued": colors.grey,
    "On time": colors.kelp,
    "Late": colors.paprika,
    "Not shipped": colors.grey
};


function hexToRgba(hex, alpha) {
    const value = hex.replace("#", "");
    const r = parseInt(value.substring(0, 2), 16);
    const g = parseInt(value.substring(2, 4), 16);
    const b = parseInt(value.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}


// Soft fill under a line that fades to transparent
function areaGradient(color) {
    return function(context) {
        const chart = context.chart;
        const area = chart.chartArea;

        if (!area) return "transparent";

        const gradient = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
        gradient.addColorStop(0, hexToRgba(color, 0.32));
        gradient.addColorStop(1, hexToRgba(color, 0));
        return gradient;
    };
}

const reportInfo = {
    overview: {
        title: "Overview",
        description: "General business performance and key metrics"
    },
    customers: {
        title: "Customer Analysis",
        description: "Customer behavior and revenue contribution"
    },
    sales: {
        title: "Sales Analysis",
        description: "Revenue trends, categories and discount patterns"
    },
    products: {
        title: "Product Analysis",
        description: "Product performance and inventory monitoring"
    },
    shipping: {
        title: "Shipping Analysis",
        description: "Shipper performance and order processing time"
    },
    quality: {
        title: "Data Quality",
        description: "Audit tables and export cleaned copies of your data"
    }
};

let currentReport = "overview";

// Used to ignore slow responses from a report the user already left
let loadToken = 0;

// Rows shown in each table (used by the Download CSV buttons)
const tableStore = {};

function isStale(token) {
    return token !== loadToken;
}


// =====================================
// Helper Functions
// =====================================

async function fetchData(url) {
    const response = await fetch(url);

    if (!response.ok) {
        let message = "Failed to load " + url;

        // Use the real reason sent by the server when there is one
        try {
            const body = await response.json();

            if (body.message) {
                message = body.message + (body.hint ? " " + body.hint : "");
            }
        } catch (parseError) {
            // keep the generic message
        }

        throw new Error(message);
    }

    return await response.json();
}


function formatNumber(value) {
    return Number(value || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2
    });
}


function formatCurrency(value) {
    return "$" + Number(value || 0).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}


// $1.2M / $45.3K style, used on chart axes
function formatCompactCurrency(value) {
    const number = Number(value || 0);
    const abs = Math.abs(number);

    if (abs >= 1000000) {
        return "$" + (number / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    }

    if (abs >= 1000) {
        return "$" + (number / 1000).toFixed(1).replace(/\.0$/, "") + "K";
    }

    return "$" + number.toLocaleString("en-US", { maximumFractionDigits: 0 });
}


// Axis ticks use the compact form, tooltips the full form
function currencyFormatter(value, full) {
    return full ? formatCurrency(value) : formatCompactCurrency(value);
}


function safeText(value) {
    return String(value ?? "").replace(/[&<>"']/g, function(char) {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return entities[char];
    });
}


function showLoading(show) {
    document.getElementById("loading-message")
        .classList.toggle("hidden", !show);

    const refreshButton = document.getElementById("refresh-button");
    refreshButton.disabled = show;
    refreshButton.textContent = show ? "Loading..." : "\u21BB Refresh";
}


const defaultErrorText =
    document.getElementById("error-message").textContent.trim();

function showError(show, message) {
    const box = document.getElementById("error-message");

    if (show) {
        box.textContent = message
            ? "Could not load this report. " + message
            : defaultErrorText;
    }

    box.classList.toggle("hidden", !show);
}


function createTableRows(elementId, rows, columns) {
    const tbody = document.getElementById(elementId);

    tableStore[elementId] = { rows: rows || [], columns: columns };

    if (!rows || rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="${columns.length}">
                    No data available
                </td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = rows.map(row => {
        return `
            <tr>
                ${columns.map(column => `
                    <td>${safeText(column.format
                        ? column.format(row[column.key])
                        : row[column.key])}</td>
                `).join("")}
            </tr>
        `;
    }).join("");
}


// =====================================
// CSV Export, Status and Last Updated
// =====================================

function csvCell(value) {
    let text = String(value ?? "");

    // Stop spreadsheet apps from running text that starts like a formula
    if (typeof value === "string" && /^[=+@]/.test(text)) {
        text = "'" + text;
    }

    return '"' + text.replace(/"/g, '""') + '"';
}


function downloadTableCsv(tableBodyId, filename) {
    const store = tableStore[tableBodyId];

    if (!store || store.rows.length === 0) {
        alert("There is no data to export yet.");
        return;
    }

    const headers = Array.from(
        document.getElementById(tableBodyId)
            .closest("table")
            .querySelectorAll("th")
    ).map(th => th.textContent.trim());

    const lines = [headers.map(csvCell).join(",")];

    store.rows.forEach(row => {
        lines.push(
            store.columns.map(column => csvCell(row[column.key])).join(",")
        );
    });

    // BOM makes Excel open the file with correct characters
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
        type: "text/csv;charset=utf-8;"
    });

    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename + ".csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
}


function setLastUpdated() {
    document.getElementById("last-updated").textContent =
        "Last updated: " + new Date().toLocaleTimeString("en-GB");
}


async function checkConnection() {
    const dot = document.getElementById("db-status-dot");
    const text = document.getElementById("db-status-text");

    try {
        const response = await fetch("/api/test");
        const data = await response.json();

        if (!response.ok || data.status !== "success") {
            throw new Error("Database check failed");
        }

        dot.classList.remove("offline");
        text.textContent = "Database Connected";

    } catch (error) {
        dot.classList.add("offline");
        text.textContent = "Database Disconnected";
    }
}


document.querySelectorAll(".export-button").forEach(button => {
    button.addEventListener("click", function() {
        downloadTableCsv(this.dataset.table, this.dataset.filename);
    });
});


// =====================================
// Chart Function
// =====================================

function createChart(canvasId, type, labels, datasets, options = {}, valueFormatter = null) {

    const canvas = document.getElementById(canvasId);

    if (!canvas) return;

    // Destroy old chart before creating a new one
    if (chartInstances[canvasId]) {
        chartInstances[canvasId].destroy();
    }

    const dark = canvas.dataset.theme === "dark";
    const textColor = dark ? "#9FB6BF" : "#5B6D75";
    const gridColor = dark ? "rgba(255, 255, 255, 0.09)" : "#E4ECEE";

    const isRound = type === "doughnut" || type === "pie";
    const isLine = type === "line";
    const horizontal = options.indexAxis === "y";

    const scales = isRound ? {} : {
        x: {
            grid: { display: false },
            border: { color: gridColor },
            ticks: {
                color: textColor,
                font: { size: 12 },
                maxRotation: 0,
                autoSkipPadding: 14
            }
        },
        y: {
            beginAtZero: true,
            grid: { color: gridColor },
            border: { display: false },
            ticks: { color: textColor, font: { size: 12 }, padding: 8 }
        }
    };

    // Horizontal bars: draw the guide lines along the value axis instead
    if (horizontal && !isRound) {
        scales.x.grid = { color: gridColor };
        scales.x.border = { display: false };
        scales.y.grid = { display: false };
    }

    const tooltip = {
        backgroundColor: dark ? "#F7FAFB" : colors.ink,
        titleColor: dark ? colors.ink : "#FFFFFF",
        bodyColor: dark ? colors.ink : "#FFFFFF",
        padding: 12,
        boxPadding: 4,
        bodyFont: { size: 13 }
    };

    // Currency / percent formatting for axis ticks and tooltips
    if (valueFormatter) {

        if (!isRound) {
            const valueAxis = horizontal ? "x" : "y";
            scales[valueAxis].beginAtZero = true;
            scales[valueAxis].ticks.callback = value => valueFormatter(value, false);
        }

        tooltip.callbacks = {
            label: function(context) {
                const raw = isRound
                    ? context.parsed
                    : (horizontal ? context.parsed.x : context.parsed.y);

                const name = isRound
                    ? context.label
                    : (context.dataset.label || "");

                return name ? name + ": " + valueFormatter(raw, true) : valueFormatter(raw, true);
            }
        };
    }

    const preparedDatasets = type === "bar"
        ? datasets.map(dataset => ({ maxBarThickness: 30, ...dataset }))
        : datasets;

    chartInstances[canvasId] = new Chart(canvas, {
        type: type,

        data: {
            labels: labels,
            datasets: preparedDatasets
        },

        options: {
            responsive: true,
            maintainAspectRatio: false,

            interaction: isLine ? { mode: "index", intersect: false } : undefined,

            plugins: {
                legend: {
                    display: isRound || datasets.length > 1,
                    position: "bottom",
                    labels: {
                        usePointStyle: true,
                        padding: 18,
                        color: textColor,
                        font: { size: 12 }
                    }
                },

                tooltip: tooltip
            },

            scales: scales,

            ...options
        }
    });
}


// =====================================
// Navigation Between Reports
// =====================================

function openReport(reportName) {

    currentReport = reportName;

    // Update buttons
    document.querySelectorAll(".nav-button").forEach(button => {
        button.classList.toggle(
            "active",
            button.dataset.report === reportName
        );
    });

    // Show selected report only
    document.querySelectorAll(".report-section").forEach(section => {
        section.classList.toggle(
            "active",
            section.id === reportName
        );
    });

    // Update page heading
    document.getElementById("page-title").textContent =
        reportInfo[reportName].title;

    document.getElementById("page-description").textContent =
        reportInfo[reportName].description;

    loadReport(reportName);
}


document.querySelectorAll(".nav-button").forEach(button => {

    button.addEventListener("click", function() {
        openReport(this.dataset.report);
    });

});


// =====================================
// Load Selected Report
// =====================================

async function loadReport(reportName) {

    const token = ++loadToken;

    showLoading(true);
    showError(false);

    try {

        if (reportName === "overview") {
            await loadOverview(token);
        }

        else if (reportName === "customers") {
            await loadCustomers(token);
        }

        else if (reportName === "sales") {
            await loadSales(token);
        }

        else if (reportName === "products") {
            await loadProducts(token);
        }

        else if (reportName === "shipping") {
            await loadShipping(token);
        }

        else if (reportName === "quality") {
            await loadQuality(token);
        }

        if (!isStale(token)) {
            setLastUpdated();
        }

    } catch (error) {

        if (!isStale(token)) {
            console.error(error);
            showError(true, error.message);
        }

    } finally {

        // Only the newest request is allowed to hide the loading state
        if (!isStale(token)) {
            showLoading(false);
            checkConnection();
        }

    }
}


// =====================================
// 1. OVERVIEW REPORT
// =====================================

async function loadOverview(token) {

    const data = await fetchData("/api/overview");

    if (isStale(token)) return;

    document.getElementById("total-revenue").textContent =
        formatCurrency(data.total_revenue);

    document.getElementById("total-orders").textContent =
        formatNumber(data.total_orders);

    document.getElementById("total-customers").textContent =
        formatNumber(data.total_customers);

    document.getElementById("average-order-value").textContent =
        formatCurrency(data.average_order_value);

    document.getElementById("total-products").textContent =
        formatNumber(data.total_products);

    document.getElementById("total-categories").textContent =
        formatNumber(data.total_categories);

    document.getElementById("total-employees").textContent =
        formatNumber(data.total_employees);

    document.getElementById("total-suppliers").textContent =
        formatNumber(data.total_suppliers);


    const monthly = data.monthly_revenue;

    createChart(
        "overviewChart",
        "line",
        monthly.map(item => item.month),
        [{
            label: "Revenue",
            data: monthly.map(item => item.revenue),
            borderColor: colors.saffron,
            backgroundColor: areaGradient(colors.saffron),
            fill: true,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5
        }],
        {},
        currencyFormatter
    );


    const categories = data.category_revenue;

    createChart(
        "overviewCategoryChart",
        "bar",
        categories.map(item => item.category_name),
        [{
            label: "Revenue",
            data: categories.map(item => item.revenue),
            backgroundColor: colors.fjord,
            borderRadius: 4
        }],
        { indexAxis: "y" },
        currencyFormatter
    );
}


// =====================================
// 2. CUSTOMER ANALYSIS
// =====================================

async function loadCustomers(token) {

    const data = await fetchData("/api/customer-analysis");

    if (isStale(token)) return;


    // Customer Types
    createChart(
        "customerTypesChart",
        "doughnut",
        data.customer_types.map(item => item.customer_type),
        [{
            data: data.customer_types.map(item => item.total_customers),
            backgroundColor: data.customer_types.map(
                item => statusColors[item.customer_type] || colors.fjord
            ),
            borderWidth: 3,
            borderColor: "#FFFFFF",
            borderRadius: 4
        }],
        { cutout: "68%" }
    );


    // Revenue Concentration
    createChart(
        "concentrationChart",
        "bar",
        data.concentration.map(item => item.customer_group),
        [{
            label: "Share of revenue",
            data: data.concentration.map(item => item.revenue_percentage),
            backgroundColor: [colors.ink, colors.fjord, colors.sky],
            borderRadius: 4
        }],
        { indexAxis: "y" },
        value => Number(value).toFixed(Number(value) % 1 ? 1 : 0) + "%"
    );


    // Top Customers
    createChart(
        "topCustomersChart",
        "bar",
        data.top_customers.map(item => item.company_name),
        [{
            label: "Revenue",
            data: data.top_customers.map(item => item.revenue),
            backgroundColor: colors.steel,
            borderRadius: 5
        }],
        {
            indexAxis: "y"
        }, currencyFormatter
    );


    // Customers Table
    createTableRows(
        "customersTable",
        data.top_customers,
        [
            { key: "company_name" },
            { key: "country" },
            { key: "revenue", format: formatCurrency }
        ]
    );
}


// =====================================
// 3. SALES ANALYSIS
// =====================================

async function loadSales(token) {

    const data = await fetchData("/api/sales-analysis");

    if (isStale(token)) return;


    // Monthly Revenue
    createChart(
        "monthlyRevenueChart",
        "line",
        data.monthly_revenue.map(item => item.month),
        [{
            label: "Revenue",
            data: data.monthly_revenue.map(item => item.revenue),
            borderColor: colors.fjord,
            backgroundColor: areaGradient(colors.fjord),
            fill: true,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5
        }],
        {},
        currencyFormatter
    );


    // Category Revenue
    createChart(
        "categoryChart",
        "bar",
        data.category_revenue.map(item => item.category_name),
        [{
            label: "Revenue",
            data: data.category_revenue.map(item => item.revenue),
            backgroundColor: colors.fjord,
            borderRadius: 6
        }],
        {
            indexAxis: "y"
        }, currencyFormatter
    );


    // Discount Analysis
    createChart(
        "discountChart",
        "bar",
        data.discount_analysis.map(item => item.discount_group),
        [{
            label: "Revenue",
            data: data.discount_analysis.map(item => item.revenue),
            backgroundColor: colors.sky,
            borderRadius: 6
        }], {}, currencyFormatter
    );


    // Monthly AOV
    createChart(
        "aovChart",
        "line",
        data.monthly_aov.map(item => item.month),
        [{
            label: "Average order value",
            data: data.monthly_aov.map(item => item.average_order_value),
            borderColor: colors.kelp,
            backgroundColor: areaGradient(colors.kelp),
            fill: true,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5
        }],
        {},
        currencyFormatter
    );


    // Discount Table
    createTableRows(
        "discountTable",
        data.discount_analysis,
        [
            { key: "discount_group" },
            { key: "units_sold", format: formatNumber },
            { key: "revenue", format: formatCurrency }
        ]
    );
}


// =====================================
// 4. PRODUCT ANALYSIS
// =====================================

async function loadProducts(token) {

    const data = await fetchData("/api/product-analysis");

    if (isStale(token)) return;


    // Top Products
    createChart(
        "topProductsChart",
        "bar",
        data.top_products.map(item => item.product_name),
        [{
            label: "Units Sold",
            data: data.top_products.map(item => item.units_sold),
            backgroundColor: colors.saffron,
            borderRadius: 5
        }],
        {
            indexAxis: "y"
        }
    );


    // Stock Status
    createChart(
        "stockStatusChart",
        "doughnut",
        data.stock_status.map(item => item.stock_status),
        [{
            data: data.stock_status.map(item => item.total_products),
            backgroundColor: data.stock_status.map(
                item => statusColors[item.stock_status] || colors.fjord
            ),
            borderWidth: 3,
            borderColor: "#FFFFFF",
            borderRadius: 4
        }],
        { cutout: "68%" }
    );


    // Inventory Summary
    const lowStockCount = data.low_stock.length;
    const discontinuedCount = data.discontinued.length;

    const totalProducts = data.stock_status.reduce(
        (sum, item) => sum + Number(item.total_products || 0), 0
    );

    document.getElementById("inventory-summary").innerHTML = `
        <div class="inventory-item">
            <span>Low Stock Products</span>
            <strong>${formatNumber(lowStockCount)}</strong>
        </div>

        <div class="inventory-item">
            <span>Discontinued Products</span>
            <strong>${formatNumber(discontinuedCount)}</strong>
        </div>

        <div class="inventory-item">
            <span>Total Products</span>
            <strong>${formatNumber(totalProducts)}</strong>
        </div>
    `;


    // Low Stock Table
    createTableRows(
        "lowStockTable",
        data.low_stock,
        [
            { key: "product_name" },
            { key: "units_in_stock" },
            { key: "reorder_level" },
            { key: "units_on_order" }
        ]
    );


    // Discontinued Table
    createTableRows(
        "discontinuedTable",
        data.discontinued,
        [
            { key: "product_name" },
            { key: "units_in_stock" },
            { key: "units_on_order" }
        ]
    );
}


// =====================================
// 5. SHIPPING ANALYSIS
// =====================================

async function loadShipping(token) {

    const data = await fetchData("/api/shipping-analysis");

    if (isStale(token)) return;


    // Orders by Shipper
    createChart(
        "shipperChart",
        "bar",
        data.shipper_performance.map(item => item.shipper),
        [{
            label: "Total Orders",
            data: data.shipper_performance.map(
                item => item.total_orders
            ),
            backgroundColor: colors.steel,
            borderRadius: 6
        }]
    );


    // Shipping Status
    createChart(
        "shippingStatusChart",
        "doughnut",
        data.shipping_status.map(item => item.shipping_status),
        [{
            data: data.shipping_status.map(item => item.total_orders),
            backgroundColor: data.shipping_status.map(
                item => statusColors[item.shipping_status] || colors.fjord
            ),
            borderWidth: 3,
            borderColor: "#FFFFFF",
            borderRadius: 4
        }],
        { cutout: "68%" }
    );


    // Processing Time
    createChart(
        "processingTimeChart",
        "bar",
        data.processing_time.map(item => item.shipper),
        [{
            label: "Average Processing Days",
            data: data.processing_time.map(item => item.average_days),
            backgroundColor: colors.saffron,
            borderRadius: 6
        }]
    );


    // Shipper Table
    createTableRows(
        "shippersTable",
        data.shipper_performance,
        [
            { key: "shipper" },
            { key: "total_orders", format: formatNumber },
            { key: "average_shipping_days", format: value =>
                value === null ? "N/A" : formatNumber(value)
            }
        ]
    );
}


// =====================================
// 6. DATA QUALITY
// =====================================

async function loadQuality(token) {

    const data = await fetchData("/api/cleaning-report");

    if (isStale(token)) return;

    const tables = data.tables || [];

    const rowsRemoved = tables.reduce(
        (sum, t) => sum + (t.original_rows - t.cleaned_rows), 0
    );

    const missingValues = tables.reduce(
        (sum, t) => sum + t.missing_values_before, 0
    );

    // One row per invalid-value issue, tagged with its table
    const invalidRows = [];

    tables.forEach(t => {
        (t.invalid_values || []).forEach(issue => {
            invalidRows.push({
                table: t.table,
                column: issue.column,
                issue: issue.issue,
                count: issue.count
            });
        });
    });

    document.getElementById("quality-tables").textContent =
        formatNumber(tables.length);

    document.getElementById("quality-rows-removed").textContent =
        formatNumber(rowsRemoved);

    document.getElementById("quality-invalid").textContent =
        formatNumber(invalidRows.length);

    document.getElementById("quality-missing").textContent =
        formatNumber(missingValues);

    createTableRows(
        "qualityTable",
        tables.map(t => ({
            table: t.table,
            original_rows: t.original_rows,
            cleaned_rows: t.cleaned_rows,
            missing_values_before: t.missing_values_before,
            required_null_rows_removed: t.required_null_rows_removed,
            duplicate_rows_removed: t.duplicate_rows_removed,
            invalid_issues: (t.invalid_values || []).length
        })),
        [
            { key: "table" },
            { key: "original_rows", format: formatNumber },
            { key: "cleaned_rows", format: formatNumber },
            { key: "missing_values_before", format: formatNumber },
            { key: "required_null_rows_removed", format: formatNumber },
            { key: "duplicate_rows_removed", format: formatNumber },
            { key: "invalid_issues", format: formatNumber }
        ]
    );

    createTableRows(
        "invalidTable",
        invalidRows,
        [
            { key: "table" },
            { key: "column" },
            { key: "issue" },
            { key: "count", format: formatNumber }
        ]
    );
}


async function runCleaning() {

    const button = document.getElementById("run-cleaning-button");
    const result = document.getElementById("quality-result");

    button.disabled = true;
    button.textContent = "Creating files...";
    result.className = "quality-result hidden";

    try {

        const response = await fetch("/api/run-cleaning", { method: "POST" });
        const data = await response.json();

        if (!response.ok || data.status !== "success") {
            throw new Error(data.message || "Cleaning failed");
        }

        result.className = "quality-result success";
        result.innerHTML = `
            <strong>${safeText(data.message)}</strong>
            <ul>
                ${data.saved_files.map(
                    file => `<li>${safeText(file)}</li>`
                ).join("")}
            </ul>
        `;

    } catch (error) {

        result.className = "quality-result error";
        result.textContent = error.message;

    } finally {

        button.disabled = false;
        button.textContent = "Create cleaned CSV files";

    }
}


document.getElementById("run-cleaning-button")
    .addEventListener("click", runCleaning);


// =====================================
// Refresh Button
// =====================================

document.getElementById("refresh-button")
    .addEventListener("click", function() {
        loadReport(currentReport);
    });


// =====================================
// Initial Dashboard Loading
// =====================================

document.addEventListener("DOMContentLoaded", function() {
    loadReport("overview");
});


