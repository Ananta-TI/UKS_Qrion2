import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BedDouble,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Pill,
  Plus,
  Stethoscope,
} from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { CountUp } from '@/components/ui/count-up';
import { TrendChart } from '@/components/dashboard/trend-chart';
import { getAuthUser } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { visitStatusLabels } from '@/lib/visit-status';
import { DAY_MS, expiryState, isExpiryWarning, isLowStock } from '@/lib/stock';

type VisitRow = {
  id: string;
  student_id: string;
  check_in_at: string;
  final_status: string | null;
  chief_complaint: string | null;
  students?: {
    full_name: string | null;
    nis: string | null;
    class: string | null;
  } | null;
};

type MedicineRow = {
  id: string;
  name: string;
  category: string | null;
  unit: string | null;
  stock: number | null;
  min_stock: number | null;
  expiry_date: string | null;
  location: string | null;
};

const statusMap: Record<string, { label: string; cls: string }> = {
  back_to_class: { label: visitStatusLabels.back_to_class, cls: 'badge badge--good' },
  referred: { label: visitStatusLabels.referred, cls: 'badge badge--bad' },
  picked_up: { label: visitStatusLabels.picked_up, cls: 'badge badge--warn' },
};

const tones = ['av--sky', 'av--teal', 'av--coral', 'av--amber', 'av--rose', 'av--plum', 'av--iris'];

const periods = [
  { key: '7', label: '7 hari', days: 7 },
  { key: '30', label: '30 hari', days: 30 },
  { key: '90', label: '3 bulan', days: 90 },
  { key: '365', label: '1 tahun', days: 365 },
];

function startOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function dayKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function percent(part: number, total: number) {
  return total ? Math.round((part / total) * 100) : 0;
}

/** Titik grafik tren: harian untuk periode pendek, bulanan untuk 1 tahun. */
function buildTrendPoints(
  periodDays: number,
  periodStart: Date,
  now: Date,
  visits: VisitRow[]
): { date: number; label: string; total: number }[] {
  if (periodDays >= 365) {
    const buckets: { date: Date; label: string; total: number }[] = [];
    const cursor = new Date(periodStart.getFullYear(), periodStart.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 1);

    while (cursor <= end) {
      buckets.push({
        date: new Date(cursor),
        label: cursor.toLocaleDateString('id-ID', { month: 'short' }),
        total: 0,
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    const index = new Map(
      buckets.map((bucket, i) => [`${bucket.date.getFullYear()}-${bucket.date.getMonth()}`, i])
    );
    visits.forEach((visit) => {
      const date = new Date(visit.check_in_at);
      // Bucket pertama bisa dimulai sebelum periode terpilih; jangan hitung
      // kunjungan di luar rentang agar total grafik sama dengan ringkasan.
      if (date.getTime() < periodStart.getTime()) return;
      const at = index.get(`${date.getFullYear()}-${date.getMonth()}`);
      if (at !== undefined) buckets[at].total += 1;
    });

    return buckets.map((bucket) => ({
      date: bucket.date.getTime(),
      label: bucket.label,
      total: bucket.total,
    }));
  }

  const start = startOfDay(periodStart);
  const buckets = Array.from({ length: periodDays }, (_, i) => {
    const date = new Date(start);
    date.setDate(date.getDate() + i);
    return {
      date,
      label: date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }),
      total: 0,
    };
  });

  const index = new Map(buckets.map((bucket, i) => [dayKey(bucket.date), i]));
  visits.forEach((visit) => {
    const at = index.get(dayKey(new Date(visit.check_in_at)));
    if (at !== undefined) buckets[at].total += 1;
  });

  return buckets.map((bucket) => ({
    date: bucket.date.getTime(),
    label: bucket.label,
    total: bucket.total,
  }));
}

/** Path SVG sparkline kartu ringkasan (garis + area di bawahnya). */
function sparkGeometry(values: number[]) {
  const width = 240;
  const height = 52;
  const pad = 3;
  const max = Math.max(1, ...values);
  const count = Math.max(values.length, 2);
  const step = (width - pad * 2) / (count - 1);

  let points = values.map((value, index) => ({
    x: pad + index * step,
    y: height - pad - (value / max) * (height - pad * 2),
  }));

  if (points.length === 0) {
    points = [
      { x: pad, y: height - pad },
      { x: width - pad, y: height - pad },
    ];
  } else if (points.length === 1) {
    points.push({ x: width - pad, y: points[0].y });
  }

  const line =
    points.length < 3
      ? points
          .map(
            (point, index) =>
              `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
          )
          .join(' ')
      : (() => {
          let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
          for (let index = 0; index < points.length - 1; index += 1) {
            const p0 = points[index - 1] ?? points[index];
            const p1 = points[index];
            const p2 = points[index + 1];
            const p3 = points[index + 2] ?? p2;
            const cp1x = p1.x + (p2.x - p0.x) / 6;
            const cp1y = p1.y + (p2.y - p0.y) / 6;
            const cp2x = p2.x - (p3.x - p1.x) / 6;
            const cp2y = p2.y - (p3.y - p1.y) / 6;
            path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
          }
          return path;
        })();
  const area = `${line} L ${points[points.length - 1].x.toFixed(1)} ${height} L ${points[0].x.toFixed(1)} ${height} Z`;

  return { line, area };
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const { user, supabase } = await getAuthUser();
  if (!user) redirect('/auth/signin');

  const params = await searchParams;
  const period = periods.find((item) => item.key === (params.period ?? '')) ?? periods[1];

  const now = new Date();
  const todayStart = startOfDay(now);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);

  const yearStart = new Date(now.getFullYear(), 0, 1);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const previousMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const periodStart = new Date(todayStart);
  periodStart.setDate(periodStart.getDate() - (period.days - 1));
  // Periode sebelumnya dipakai untuk membandingkan tren pada kartu grafik.
  const previousPeriodStart = new Date(periodStart);
  previousPeriodStart.setDate(previousPeriodStart.getDate() - period.days);

  const lookback = new Date(
    Math.min(yearStart.getTime(), previousPeriodStart.getTime())
  );

  // Mulai query data lebih dulu, lalu ambil profil paralel dengan query tersebut.
  const dataPromise = Promise.all([
    fetchAllRows<VisitRow>((from, to) =>
      supabase
        .from('visits')
        .select(
          'id,student_id,check_in_at,final_status,chief_complaint,students(full_name,nis,class)'
        )
        .gte('check_in_at', lookback.toISOString())
        .order('check_in_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    supabase
      .from('medicines')
      .select('id,name,category,unit,stock,min_stock,expiry_date,location')
      .order('name', { ascending: true }),
  ]);

  const [visitsRes, medicinesRes] = await dataPromise;

  const visits = (visitsRes.data ?? []) as unknown as VisitRow[];
  const medicines = (medicinesRes.data ?? []) as MedicineRow[];

  const inRange = (visit: VisitRow, from: Date, to?: Date) => {
    const time = new Date(visit.check_in_at).getTime();
    return time >= from.getTime() && (to ? time < to.getTime() : true);
  };

  const todayVisits = visits.filter((visit) => inRange(visit, todayStart, tomorrowStart));
  const yesterdayVisits = visits.filter((visit) => inRange(visit, yesterdayStart, todayStart));
  const todayCount = todayVisits.length;
  const yesterdayCount = yesterdayVisits.length;
  const dayDelta =
    yesterdayCount > 0
      ? Math.round(((todayCount - yesterdayCount) / yesterdayCount) * 100)
      : todayCount > 0
        ? 100
        : 0;

  const monthTotal = visits.filter((visit) => inRange(visit, monthStart, nextMonthStart)).length;
  const previousMonthTotal = visits.filter((visit) =>
    inRange(visit, previousMonthStart, monthStart)
  ).length;
  const monthGrowth =
    previousMonthTotal > 0
      ? Math.round(((monthTotal - previousMonthTotal) / previousMonthTotal) * 100)
      : null;

  const yearVisits = visits.filter((visit) => inRange(visit, yearStart));
  const yearTotal = yearVisits.length;
  const referredYear = yearVisits.filter((visit) => visit.final_status === 'referred').length;
  const returnedYear = yearVisits.filter((visit) => visit.final_status === 'back_to_class').length;
  const referredStudentsYear = new Set(
    yearVisits
      .filter((visit) => visit.final_status === 'referred')
      .map((visit) => visit.student_id)
  ).size;
  const returnedStudentsYear = new Set(
    yearVisits
      .filter((visit) => visit.final_status === 'back_to_class')
      .map((visit) => visit.student_id)
  ).size;
  const referralRate = percent(referredYear, yearTotal);
  const returnRate = percent(returnedYear, yearTotal);

  const periodVisits = visits.filter((visit) => inRange(visit, periodStart));
  const previousPeriodTotal = visits.filter((visit) =>
    inRange(visit, previousPeriodStart, periodStart)
  ).length;
  const periodDelta =
    previousPeriodTotal > 0
      ? Math.round(((periodVisits.length - previousPeriodTotal) / previousPeriodTotal) * 100)
      : periodVisits.length > 0
        ? 100
        : 0;

  const trendPoints = buildTrendPoints(period.days, periodStart, now, visits);

  // Sparkline kartu ringkasan: 7 hari terakhir dan bulan berjalan.
  const todaySparkStart = new Date(todayStart);
  todaySparkStart.setDate(todaySparkStart.getDate() - 6);
  const todaySpark = sparkGeometry(
    buildTrendPoints(7, todaySparkStart, now, visits).map((point) => point.total)
  );
  const monthSpark = sparkGeometry(
    buildTrendPoints(now.getDate(), monthStart, now, visits).map((point) => point.total)
  );

  const lowStockAll = medicines.filter((medicine) =>
    isLowStock(medicine.stock, medicine.min_stock)
  );
  const lowStock = [...lowStockAll]
    .sort((a, b) => (a.stock ?? 0) - (a.min_stock ?? 5) - ((b.stock ?? 0) - (b.min_stock ?? 5)))
    .slice(0, 3);

  const expiringAll = medicines
    .filter((medicine) => isExpiryWarning(medicine.expiry_date, now.getTime()))
    .sort(
      (a, b) =>
        new Date(a.expiry_date ?? 0).getTime() - new Date(b.expiry_date ?? 0).getTime()
    );
  const expiringList = expiringAll.slice(0, 3);

  const attentionCount = new Set([
    ...lowStockAll.map((medicine) => medicine.id),
    ...expiringAll.map((medicine) => medicine.id),
  ]).size;

  const complaintMap = new Map<string, { label: string; count: number }>();
  periodVisits.forEach((visit) => {
    const text = visit.chief_complaint?.trim();
    if (!text) return;
    const key = text.toLowerCase();
    const item = complaintMap.get(key) ?? { label: text, count: 0 };
    item.count += 1;
    complaintMap.set(key, item);
  });
  const topComplaints = [...complaintMap.entries()]
    .map(([key, value]) => ({ key, ...value }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 5);
  const maxComplaint = Math.max(1, ...topComplaints.map((item) => item.count));

  const recentVisits = visits.slice(0, 5);

  // Tiga siswa dengan kunjungan terbanyak. Pakai tahun berjalan bila ada
  // datanya, kalau belum ada pakai seluruh data yang termuat.
  const sickSource = yearVisits.length > 0 ? yearVisits : visits;
  const sickPeriodLabel = yearVisits.length > 0 ? 'Tahun ini' : 'Semua data';
  const sickMap = new Map<
    string,
    { id: string; name: string; className: string | null; count: number; lastComplaint: string | null }
  >();
  for (const visit of sickSource) {
    const student = visit.students;
    const item = sickMap.get(visit.student_id) ?? {
      id: visit.student_id,
      name: student?.full_name ?? 'Siswa',
      className: student?.class ?? null,
      count: 0,
      lastComplaint: null,
    };
    item.count += 1;
    if (!item.lastComplaint && visit.chief_complaint?.trim()) {
      item.lastComplaint = visit.chief_complaint.trim();
    }
    sickMap.set(visit.student_id, item);
  }
  const topSick = [...sickMap.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 3);

  return (
    <AppShell title="Dashboard" crumbs={[{ label: 'UKS', href: '/' }, { label: 'Dashboard' }]}>
      <div className="dash">
        <section className="dash__kpis" aria-label="Ringkasan kunjungan">
          <article className="kpi kpi--green">
            <div className="kpi__head">
              <span className="kpi__ico kpi__ico--green">
                <Stethoscope className="ico" />
              </span>
              <div className="kpi__heading">
                <span className="kpi__label">Kunjungan hari ini</span>
                <span
                  className={`kpi__trend ${
                    dayDelta > 0
                      ? 'kpi__trend--up'
                      : dayDelta < 0
                        ? 'kpi__trend--down'
                        : 'kpi__trend--flat'
                  }`}
                >
                  {dayDelta !== 0 ? (
                    dayDelta < 0 ? (
                      <ArrowDownRight className="ico" />
                    ) : (
                      <ArrowUpRight className="ico" />
                    )
                  ) : (
                    <span className="kpi__dot" aria-hidden="true" />
                  )}
                  {dayDelta === 0
                    ? 'Tetap dibanding kemarin'
                    : `${dayDelta > 0 ? '+' : ''}${dayDelta}% dibanding kemarin`}
                </span>
              </div>
            </div>
            <div className="kpi__valueBox">
              <div className="kpi__value">
                <CountUp value={todayCount} />
              </div>
              <small className="kpi__unit">kunjungan</small>
            </div>
            <div className="kpi__viz kpi__viz--spark" aria-hidden="true">
              <svg className="kpi__spark" viewBox="0 0 240 52" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="kpiSparkGreen" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4ed69b" stopOpacity=".26" />
                    <stop offset="100%" stopColor="#4ed69b" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={todaySpark.area} fill="url(#kpiSparkGreen)" />
                <path
                  d={todaySpark.line}
                  fill="none"
                  stroke="#2aa876"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
          </article>

          <article className="kpi kpi--blue">
            <div className="kpi__head">
              <span className="kpi__ico kpi__ico--blue">
                <CalendarDays className="ico" />
              </span>
              <div className="kpi__heading">
                <span className="kpi__label">Kunjungan bulan ini</span>
                <span
                  className={`kpi__trend ${
                    monthGrowth === null || monthGrowth === 0
                      ? 'kpi__trend--flat'
                      : monthGrowth < 0
                        ? 'kpi__trend--down'
                        : 'kpi__trend--up'
                  }`}
                >
                  {monthGrowth === null || monthGrowth === 0 ? (
                    <>
                      <span className="kpi__dot" aria-hidden="true" />
                      {monthGrowth === null ? 'Bulan berjalan' : 'Tetap dari bulan lalu'}
                    </>
                  ) : (
                    <>
                      {monthGrowth < 0 ? (
                        <ArrowDownRight className="ico" />
                      ) : (
                        <ArrowUpRight className="ico" />
                      )}
                      {`${monthGrowth > 0 ? '+' : ''}${monthGrowth}% dari bulan lalu`}
                    </>
                  )}
                </span>
              </div>
            </div>
            <div className="kpi__valueBox">
              <div className="kpi__value">
                <CountUp value={monthTotal} />
              </div>
              <small className="kpi__unit">kunjungan</small>
            </div>
            <div className="kpi__viz kpi__viz--spark" aria-hidden="true">
              <svg className="kpi__spark" viewBox="0 0 240 52" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="kpiSparkBlue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6aa8ff" stopOpacity=".26" />
                    <stop offset="100%" stopColor="#6aa8ff" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={monthSpark.area} fill="url(#kpiSparkBlue)" />
                <path
                  d={monthSpark.line}
                  fill="none"
                  stroke="#3b7de0"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
          </article>

          <article className="kpi kpi--red">
            <div className="kpi__head">
              <span className="kpi__ico kpi__ico--red">
                <AlertTriangle className="ico" />
              </span>
              <div className="kpi__heading">
                <span className="kpi__label">Dirujuk tahun ini</span>
              </div>
            </div>
            <div className="kpi__valueBox">
              <div className="kpi__value">
                <CountUp value={referredStudentsYear} />
              </div>
              <small className="kpi__unit">siswa</small>
            </div>
            <div className="kpi__viz kpi__viz--progress">
              <span className="kpi__caption">
                {referralRate}% dari {yearTotal} kunjungan
              </span>
              <span
                className="kpi__progress"
                role="img"
                aria-label={`${referralRate}% dari ${yearTotal} kunjungan dirujuk`}
              >
                <i style={{ width: `${Math.min(100, Math.max(0, referralRate))}%` }} />
              </span>
            </div>
          </article>

          <article className="kpi kpi--violet">
            <div className="kpi__head">
              <span className="kpi__ico kpi__ico--violet">
                <BedDouble className="ico" />
              </span>
              <div className="kpi__heading">
                <span className="kpi__label">Istirahat di UKS</span>
              </div>
            </div>
            <div className="kpi__valueBox">
              <div className="kpi__value">
                <CountUp value={returnedStudentsYear} />
              </div>
              <small className="kpi__unit">siswa</small>
            </div>
            <div className="kpi__viz kpi__viz--progress">
              <span className="kpi__caption">
                {returnRate}% dari {yearTotal} kunjungan
              </span>
              <span
                className="kpi__progress"
                role="img"
                aria-label={`${returnRate}% dari ${yearTotal} kunjungan istirahat di UKS`}
              >
                <i style={{ width: `${Math.min(100, Math.max(0, returnRate))}%` }} />
              </span>
            </div>
          </article>
        </section>

        <div className="dash__split dash__split--main">
          <TrendChart
            points={trendPoints}
            periodKey={period.key}
            periodLabel={period.label}
            total={periodVisits.length}
            delta={periodDelta}
          />

          <section className="card attention">
            <header className="attention__head">
              <h2>Perlu perhatian</h2>
              {attentionCount > 0 && (
                <span className="badge badge--bad">
                  <AlertTriangle className="ico" style={{ width: 12, height: 12 }} />
                  {attentionCount} obat
                </span>
              )}
            </header>

            {lowStockAll.length === 0 && expiringAll.length === 0 ? (
              <div className="attention__safe">
                <span className="attention__safeIco">
                  <CheckCircle2 className="ico" />
                </span>
                <div>
                  <b>Semua aman</b>
                  <small>Stok dan masa berlaku obat dalam kondisi baik.</small>
                </div>
              </div>
            ) : (
              <>
                <div className="attention__group">
                  <p className="attention__label">Stok menipis</p>
                  {lowStock.length === 0 ? (
                    <p className="attention__empty">Semua stok di atas batas minimum.</p>
                  ) : (
                    lowStock.map((medicine) => {
                      const min = medicine.min_stock ?? 5;
                      const stock = medicine.stock ?? 0;
                      const unit = medicine.unit ?? 'pcs';
                      return (
                        <div className="attention__row" key={medicine.id}>
                          <span className="attention__ico attention__ico--low">
                            <Pill className="ico" />
                          </span>
                          <div className="attention__main">
                            <b>{medicine.name}</b>
                            <small>
                              min {min} {unit}
                            </small>
                          </div>
                          <span className="badge badge--warn attention__badge">
                            Sisa {stock} {unit}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="attention__group">
                  <p className="attention__label">Mendekati kedaluwarsa</p>
                  {expiringList.length === 0 ? (
                    <p className="attention__empty">
                      Tidak ada obat yang mendekati kedaluwarsa.
                    </p>
                  ) : (
                    expiringList.map((medicine) => {
                      const state = expiryState(medicine.expiry_date, now.getTime());
                      const expiry = medicine.expiry_date
                        ? new Date(medicine.expiry_date)
                        : null;
                      const dateText = expiry
                        ? expiry.toLocaleDateString('id-ID', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                          })
                        : '—';
                      const daysLeft = expiry
                        ? Math.max(
                            1,
                            Math.ceil((expiry.getTime() - now.getTime()) / DAY_MS)
                          )
                        : 0;
                      return (
                        <div className="attention__row" key={medicine.id}>
                          <span className="attention__ico attention__ico--exp">
                            <AlertTriangle className="ico" />
                          </span>
                          <div className="attention__main">
                            <b>{medicine.name}</b>
                            <small>{dateText}</small>
                          </div>
                          <span
                            className={`badge attention__badge ${
                              state === 'expired' ? 'badge--bad' : 'badge--warn'
                            }`}
                          >
                            {state === 'expired' ? 'Kedaluwarsa' : `${daysLeft} hari lagi`}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            <div className="attention__foot">
              <Link
                href="/inventory"
                prefetch={false}
                className="btn btn--ghost btn--sm attention__link"
              >
                Kelola inventaris <ChevronRight className="ico" />
              </Link>
            </div>
          </section>
        </div>

        <section className="sick" aria-label="Siswa paling sering sakit">
          <header className="sick__head">
            <h2>Siswa paling sering sakit</h2>
            <span className="badge badge--plain">{sickPeriodLabel}</span>
          </header>

          {topSick.length === 0 ? (
            <div className="empty">
              <ClipboardList className="ico" />
              <div className="empty__title">Belum ada data</div>
              <div className="empty__text">
                Siswa dengan kunjungan terbanyak akan tampil di sini.
              </div>
            </div>
          ) : (
            <div className="sick-grid">
              {topSick.map((student, index) => (
                <article className="card sick-card" key={student.id}>
                  <span className={`av av--xl ${tones[index % tones.length]}`}>
                    {student.name.charAt(0).toUpperCase()}
                  </span>
                  <div className="sick-card__main">
                    <b>{student.name}</b>
                    <small>Kelas {student.className ?? '-'}</small>
                    <div className="sick-card__meta">
                      <span className="badge badge--bad">{student.count}× kunjungan</span>
                      {student.lastComplaint && (
                        <span className="sick-card__complaint">{student.lastComplaint}</span>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <div className="dash__split dash__split--lists">
          <section className="card recent">
            <header className="card__head">
              <h2 className="card__title">Kunjungan terkini</h2>
              <Link href="/visits" prefetch={false} className="card__link dash-link">
                Lihat semua <ChevronRight className="ico" />
              </Link>
            </header>

            {recentVisits.length === 0 ? (
              <div className="empty">
                <ClipboardList className="ico" />
                <div className="empty__title">Belum ada kunjungan</div>
                <div className="empty__text">Kunjungan yang dicatat akan muncul di sini.</div>
                <Link href="/visits/new" prefetch={false} className="btn btn--primary btn--sm">
                  <Plus className="ico" /> Catat kunjungan
                </Link>
              </div>
            ) : (
              <div className="recent__table">
                <div className="recent__head" aria-hidden="true">
                  <span>Siswa</span>
                  <span>Keluhan</span>
                  <span>Waktu</span>
                  <span>Status</span>
                </div>
                {recentVisits.map((visit, index) => {
                  const status = statusMap[visit.final_status ?? ''] ?? {
                    label: 'Belum diisi',
                    cls: 'badge badge--plain',
                  };
                  const when = new Date(visit.check_in_at);
                  const dateText = when.toLocaleDateString('id-ID', {
                    day: '2-digit',
                    month: '2-digit',
                    year: '2-digit',
                  });
                  const timeText = when.toLocaleTimeString('id-ID', {
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  const name = visit.students?.full_name ?? 'Siswa';
                  return (
                    <div className="recent__row" key={visit.id}>
                      <div className="recent__student">
                        <span className={`av av--sm ${tones[index % tones.length]}`}>
                          {name.charAt(0).toUpperCase()}
                        </span>
                        <div className="recent__studentText">
                          <b>{name}</b>
                          <small>Kelas {visit.students?.class ?? '-'}</small>
                        </div>
                      </div>
                      <span className="recent__complaint">
                        {visit.chief_complaint?.trim() || '—'}
                      </span>
                      <span className="recent__time">
                        {dateText}, {timeText}
                      </span>
                      <span className={status.cls}>{status.label}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card complaints">
            <header className="card__head">
              <h2 className="card__title">Keluhan terbanyak</h2>
              <span className="badge badge--plain">{period.label}</span>
            </header>

            {topComplaints.length === 0 ? (
              <div className="empty">
                <ClipboardList className="ico" />
                <div className="empty__title">Belum ada keluhan</div>
                <div className="empty__text">
                  Keluhan yang dicatat pada {period.label} terakhir akan dirangkum di sini.
                </div>
              </div>
            ) : (
              <div className="complaints__list">
                {topComplaints.map((item, index) => (
                  <div className="complaints__row" key={item.key}>
                    <span className="complaints__rank">{index + 1}</span>
                    <b>{item.label}</b>
                    <span className="complaints__count">{item.count}</span>
                    <span className="complaints__bar">
                      <i style={{ width: `${(item.count / maxComplaint) * 100}%` }} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}
