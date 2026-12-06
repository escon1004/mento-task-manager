# 화면 시안 빌드
#  - components/(header, sidebar, chat) + pages/<화면>.svg 를 조립해 screens/<화면>.svg/png 생성
#  - pages/login.svg 처럼 1440x900 단독 화면은 그대로 screens/ 로 렌더링
#  - ui/<영역>/*.svg 를 모아 catalog.svg/png 생성
# 사용법: powershell -ExecutionPolicy Bypass -File build.ps1   (-NoLabels 로 영역 라벨 제거)
#         -Only kanban,gantt 로 일부 화면만 렌더링 (카탈로그 생략)
param([switch]$NoLabels, [string[]]$Only)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding($false)
$font = "font-family=`"'Segoe UI', 'Malgun Gothic', sans-serif`""
$screenDir = Join-Path $root 'screens'
New-Item -ItemType Directory -Force $screenDir | Out-Null

function Read-Svg($path) { [IO.File]::ReadAllText($path, $utf8) }
function Get-Inner($src) {
    $inner = [regex]::Match($src, '(?s)<svg[^>]*>(.*)</svg>').Groups[1].Value
    if ($NoLabels) { $inner = [regex]::Replace($inner, '(?s)\s*<g class="area-label".*?</g>', '') }
    $inner
}

# ---------- 화면 목록 ----------
# name   : 결과 파일 이름 (screens/<name>.svg/png)
# page   : 가운데에 넣을 pages/<page>.svg (생략하면 name 과 같음)
# base   : page 아래에 먼저 깔 페이지 (드로어처럼 다른 화면 위에 겹치는 경우)
# overlay: 화면 전체 위에 덧그릴 overlays/<overlay>.svg (1440x900, 드롭다운·모달)
# shell  : 헤더+메뉴+채팅 틀 사용 여부 / active: 좌측 메뉴에서 강조할 항목(y, 라벨)
$W = 1440; $H = 900
$menu = @{
    dashboard   = @{ y = 108; label = '대시보드' }
    kanban      = @{ y = 156; label = '칸반 보드' }
    gantt       = @{ y = 204; label = '간트 차트' }
    members     = @{ y = 340; label = '팀원 관리' }
    permissions = @{ y = 388; label = '권한 관리' }
    settings    = @{ y = 740; label = '설정' }
}
$screens = @(
    @{ name = 'dashboard';        shell = $true; active = $menu.dashboard },
    @{ name = 'project-switcher'; shell = $true; active = $menu.dashboard; page = 'dashboard'; overlay = 'project-switcher' },
    @{ name = 'project-new';      shell = $true; active = $menu.dashboard; page = 'dashboard'; overlay = 'project-new' },
    @{ name = 'kanban';           shell = $true; active = $menu.kanban },
    @{ name = 'task-detail';      shell = $true; active = $menu.kanban; base = 'kanban' },
    @{ name = 'gantt';            shell = $true; active = $menu.gantt },
    @{ name = 'members';          shell = $true; active = $menu.members },
    @{ name = 'permissions';      shell = $true; active = $menu.permissions },
    @{ name = 'settings-llm';     shell = $true; active = $menu.settings },
    @{ name = 'settings-search';  shell = $true; active = $menu.settings },
    @{ name = 'settings-memory';  shell = $true; active = $menu.settings },
    @{ name = 'login';            shell = $false }
)
foreach ($s in $screens) { if (-not $s.page) { $s.page = $s.name } }

$header  = Get-Inner (Read-Svg (Join-Path $root 'components\header.svg'))
$sidebar = Get-Inner (Read-Svg (Join-Path $root 'components\sidebar.svg'))
$chat    = Get-Inner (Read-Svg (Join-Path $root 'components\chat.svg'))

if ($Only) { $Only = $Only -split ',' | ForEach-Object { $_.Trim() } }
if ($Only) { $screens = @($screens | Where-Object { $Only -contains $_.name }) }
$screens = @($screens | Where-Object {
    (Test-Path (Join-Path $root "pages\$($_.page).svg")) -and
    (-not $_.overlay -or (Test-Path (Join-Path $root "overlays\$($_.overlay).svg"))) })

foreach ($s in $screens) {
    $page = Read-Svg (Join-Path $root "pages\$($s.page).svg")
    $overlay = ''
    if ($s.overlay) { $overlay = "  <g id=`"overlay`">" + (Get-Inner (Read-Svg (Join-Path $root "overlays\$($s.overlay).svg"))) + "  </g>`n" }
    $pageInner = Get-Inner $page
    # base: 다른 페이지 위에 겹쳐 보이는 화면(드로어, 모달)은 바탕 페이지를 먼저 그림
    if ($s.base) { $pageInner = (Get-Inner (Read-Svg (Join-Path $root "pages\$($s.base).svg"))) + $pageInner }
    if ($s.shell) {
        $a = $s.active
        $activeMenu = @"
    <g id="menu-active">
      <rect x="12" y="$($a.y)" width="216" height="40" rx="8" fill="#EEF2FF"/>
      <rect x="28" y="$($a.y + 12)" width="16" height="16" rx="4" fill="#6366F1"/>
      <text x="56" y="$($a.y + 25)" font-size="14" font-weight="600" fill="#4338CA">$($a.label)</text>
    </g>
"@
        $svg = @"
<svg xmlns="http://www.w3.org/2000/svg" width="$W" height="$H" viewBox="0 0 $W $H" $font>
  <!-- 자동 생성 파일: components/, pages/ 를 수정한 뒤 build.ps1 을 실행하세요 -->
  <rect width="$W" height="$H" fill="#F4F5F7"/>
  <g id="header">$header  </g>
  <g id="sidebar" transform="translate(0, 64)">$sidebar$activeMenu  </g>
  <g id="page" transform="translate(240, 64)">$pageInner  </g>
  <g id="chat" transform="translate(1060, 64)">$chat  </g>
$overlay</svg>
"@
    } else {
        $svg = $page
    }
    [IO.File]::WriteAllText((Join-Path $screenDir "$($s.name).svg"), $svg, $utf8)
}

# ---------- 모바일 화면 (375x812) ----------
# shell: 상단 바(100) + pages/mobile/<page>.svg(375x628) + 하단 탭 바(84) / tab: 활성 탭 순번
$MW = 375; $MH = 812
$mobileDir = Join-Path $screenDir 'mobile'
New-Item -ItemType Directory -Force $mobileDir | Out-Null
$tabs = @('홈', '칸반', '간트', '팀원', 'Agent')
$mScreens = @(
    @{ name = 'm-login';            shell = $false },
    @{ name = 'm-dashboard';        shell = $true; tab = 0 },
    @{ name = 'm-project-switcher'; shell = $true; tab = 0; page = 'm-dashboard'; overlay = 'm-project-switcher' },
    @{ name = 'm-kanban';           shell = $true; tab = 1 },
    @{ name = 'm-task-detail';      shell = $false },
    @{ name = 'm-gantt';            shell = $true; tab = 2 },
    @{ name = 'm-members';          shell = $true; tab = 3 },
    @{ name = 'm-agent';            shell = $true; tab = 4 },
    @{ name = 'm-settings-llm';     shell = $false },
    @{ name = 'm-settings-search';  shell = $false },
    @{ name = 'm-settings-memory';  shell = $false }
)
foreach ($s in $mScreens) { if (-not $s.page) { $s.page = $s.name } }
$allMobile = $mScreens
if ($Only) { $mScreens = @($mScreens | Where-Object { $Only -contains $_.name -or $Only -contains 'mobile' }) }
$mScreens = @($mScreens | Where-Object { Test-Path (Join-Path $root "pages\mobile\$($_.page).svg") })

$mTop = Get-Inner (Read-Svg (Join-Path $root 'components\m-topbar.svg'))
$mTab = Get-Inner (Read-Svg (Join-Path $root 'components\m-tabbar.svg'))
foreach ($s in $mScreens) {
    $page = Read-Svg (Join-Path $root "pages\mobile\$($s.page).svg")
    $overlay = ''
    if ($s.overlay) { $overlay = "  <g id=`"overlay`">" + (Get-Inner (Read-Svg (Join-Path $root "overlays\$($s.overlay).svg"))) + "  </g>`n" }
    if ($s.shell) {
        $cx = 37.5 + 75 * $s.tab
        $activeTab = @"
    <g id="tab-active">
      <rect x="$($cx - 11)" y="10" width="22" height="22" rx="6" fill="#6366F1"/>
      <rect x="$($cx - 30)" y="36" width="60" height="16" fill="#FFFFFF"/>
      <text x="$cx" y="48" font-size="11" font-weight="600" fill="#4338CA" text-anchor="middle">$($tabs[$s.tab])</text>
    </g>
"@
        $svg = @"
<svg xmlns="http://www.w3.org/2000/svg" width="$MW" height="$MH" viewBox="0 0 $MW $MH" $font>
  <!-- 자동 생성 파일: components/m-*.svg, pages/mobile/ 을 수정한 뒤 build.ps1 을 실행하세요 -->
  <rect width="$MW" height="$MH" fill="#F4F5F7"/>
  <g id="m-page" transform="translate(0, 100)">$(Get-Inner $page)  </g>
  <g id="m-topbar">$mTop  </g>
  <g id="m-tabbar" transform="translate(0, 728)">$mTab$activeTab  </g>
$overlay</svg>
"@
    } else {
        $svg = $page
    }
    [IO.File]::WriteAllText((Join-Path $mobileDir "$($s.name).svg"), $svg, $utf8)
}

# 모바일 개요: 모든 모바일 화면을 한 장에 (4열)
$cols = 4; $gap = 48; $mpad = 48; $titleH = 36
$rows = [math]::Ceiling($allMobile.Count / $cols)
$OW = $mpad * 2 + $cols * $MW + ($cols - 1) * $gap
$OH = $mpad + 56 + $rows * ($titleH + $MH + $gap) + $mpad - $gap
$ov = New-Object System.Collections.Generic.List[string]
$ov.Add("  <text x=`"$mpad`" y=`"$($mpad + 28)`" font-size=`"30`" font-weight=`"700`" fill=`"#111827`">Mobile · 375 × 812</text>")
$i = 0
foreach ($s in $allMobile) {
    $f = Join-Path $mobileDir "$($s.name).svg"
    if (-not (Test-Path $f)) { $i++; continue }
    $c = $i % $cols; $r = [math]::Floor($i / $cols)
    $x = $mpad + $c * ($MW + $gap); $y = $mpad + 56 + $r * ($titleH + $MH + $gap)
    $ov.Add("  <text x=`"$x`" y=`"$($y + 22)`" font-size=`"16`" font-weight=`"600`" fill=`"#374151`">$($s.name)</text>")
    $ov.Add("  <clipPath id=`"clip-$i`"><rect x=`"$x`" y=`"$($y + $titleH)`" width=`"$MW`" height=`"$MH`" rx=`"28`"/></clipPath>")
    $ov.Add("  <g clip-path=`"url(#clip-$i)`">" + ((Read-Svg $f) -replace '^\s*<svg', "<svg x=`"$x`" y=`"$($y + $titleH)`"").TrimEnd() + "</g>")
    $ov.Add("  <rect x=`"$x`" y=`"$($y + $titleH)`" width=`"$MW`" height=`"$MH`" rx=`"28`" fill=`"none`" stroke=`"#D1D5DB`" stroke-width=`"2`"/>")
    $i++
}
$overview = @"
<svg xmlns="http://www.w3.org/2000/svg" width="$OW" height="$OH" viewBox="0 0 $OW $OH" $font>
  <rect width="$OW" height="$OH" fill="#EEF0F3"/>
$($ov -join "`n")
</svg>
"@
$overviewSvg = Join-Path $screenDir 'mobile-overview.svg'
[IO.File]::WriteAllText($overviewSvg, $overview, $utf8)

# ---------- UI 컴포넌트 카탈로그 ----------
$uiGroups = @(
    @{ dir = 'common';  title = 'Common' },
    @{ dir = 'header';  title = 'Header' },
    @{ dir = 'sidebar'; title = 'Left Menu' },
    @{ dir = 'page';    title = 'Page' },
    @{ dir = 'task';    title = 'Task / 일정' },
    @{ dir = 'team';    title = 'Team / 권한' },
    @{ dir = 'auth';    title = 'Auth' },
    @{ dir = 'chat';    title = 'Agent Chat' }
)
$CW = 1280; $pad = 40; $gapX = 40; $capH = 22
$parts = New-Object System.Collections.Generic.List[string]
$y = $pad
$parts.Add("  <text x=`"$pad`" y=`"$($y + 24)`" font-size=`"26`" font-weight=`"700`" fill=`"#111827`">UI Components</text>")
$y += 56
foreach ($g in $uiGroups) {
    $dir = Join-Path $root "ui\$($g.dir)"
    if (-not (Test-Path $dir)) { continue }
    $files = Get-ChildItem $dir -Filter *.svg | Sort-Object Name
    if (-not $files) { continue }
    $parts.Add("  <line x1=`"$pad`" y1=`"$y`" x2=`"$($CW - $pad)`" y2=`"$y`" stroke=`"#E5E7EB`"/>")
    $parts.Add("  <text x=`"$pad`" y=`"$($y + 34)`" font-size=`"18`" font-weight=`"700`" fill=`"#4338CA`">$($g.title)</text>")
    $y += 56
    $x = $pad; $rowH = 0
    foreach ($f in $files) {
        $src = Read-Svg $f.FullName
        $fw = [int][regex]::Match($src, '<svg[^>]*\swidth="(\d+)"').Groups[1].Value
        $fh = [int][regex]::Match($src, '<svg[^>]*\sheight="(\d+)"').Groups[1].Value
        if ($x -gt $pad -and ($x + $fw) -gt ($CW - $pad)) { $y += $rowH + $capH + 32; $x = $pad; $rowH = 0 }
        $parts.Add("  <text x=`"$x`" y=`"$($y + 12)`" font-size=`"12`" font-weight=`"600`" fill=`"#6B7280`">$($f.BaseName)</text>")
        $parts.Add(($src -replace '^\s*<svg', "  <svg x=`"$x`" y=`"$($y + $capH)`"").TrimEnd())
        $x += $fw + $gapX
        if ($fh -gt $rowH) { $rowH = $fh }
    }
    $y += $rowH + $capH + 40
}
$CH = $y
$catalog = @"
<svg xmlns="http://www.w3.org/2000/svg" width="$CW" height="$CH" viewBox="0 0 $CW $CH" $font>
  <!-- 자동 생성 파일: ui/**/*.svg 를 수정한 뒤 build.ps1 을 실행하세요 -->
  <rect width="$CW" height="$CH" fill="#FAFAFB"/>
$($parts -join "`n")
</svg>
"@
$catalogSvg = Join-Path $root 'catalog.svg'
[IO.File]::WriteAllText($catalogSvg, $catalog, $utf8)

# ---------- PNG 렌더링 (Edge/Chrome headless) ----------
$browser = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw 'Edge 또는 Chrome 을 찾을 수 없습니다.' }

# 렌더링마다 임시 프로필을 따로 써서 실행 중인 브라우저와 겹치지 않게 하고, 60초가 넘으면 중단
function Render-Png($svgPath, $pngPath, $w, $h) {
    $profileDir = Join-Path $env:TEMP ("svg-render-" + [guid]::NewGuid())
    $url = 'file:///' + ($svgPath -replace '\\', '/')
    $argList = @('--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        "--user-data-dir=`"$profileDir`"", "--window-size=$w,$h", "--screenshot=`"$pngPath`"", "`"$url`"")
    $p = Start-Process -FilePath $browser -ArgumentList $argList -PassThru -WindowStyle Hidden
    if (-not $p.WaitForExit(60000)) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        Write-Warning "시간 초과: $pngPath"
    }
    Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $pngPath) { Write-Host "  $([IO.Path]::GetFileName($pngPath))" }
}

foreach ($s in $screens) {
    Render-Png (Join-Path $screenDir "$($s.name).svg") (Join-Path $screenDir "$($s.name).png") $W $H
}
foreach ($s in $mScreens) {
    Render-Png (Join-Path $mobileDir "$($s.name).svg") (Join-Path $mobileDir "$($s.name).png") $MW $MH
}
if ($mScreens.Count -gt 0) { Render-Png $overviewSvg (Join-Path $screenDir 'mobile-overview.png') $OW $OH }
if (-not $Only) { Render-Png $catalogSvg (Join-Path $root 'catalog.png') $CW $CH }
Write-Host "완료: screens/*.png, catalog.png"
