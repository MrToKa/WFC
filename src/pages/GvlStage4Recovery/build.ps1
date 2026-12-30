param([string]$VerifiedAudit,[switch]$Install,[switch]$ExpiredPairOnly)
$ErrorActionPreference='Stop'
$base=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$out=New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('wfc-gvl244-recovery-'+[Guid]::NewGuid().ToString('N')))
$utf8=[Text.UTF8Encoding]::new($false)
$OutputEncoding=$utf8
$auditSha='preview-only'
$mode=if($ExpiredPairOnly){'expired-pair'}else{'unfinished'}
$route=if($ExpiredPairOnly){'gvl244-stage4-expired-pair'}else{'gvl244-stage4-recovery'}
if($Install -and -not $VerifiedAudit){throw 'Installation requires the completed and independently verified run audit.'}
if($VerifiedAudit){
    $file=(Resolve-Path -LiteralPath $VerifiedAudit).Path
    $auditText=[IO.File]::ReadAllText($file,$utf8)
    $audit=$auditText | ConvertFrom-Json
    if($audit.project -ne 'da667921-1f13-4c1d-9f87-063d127b98ce' -or $audit.modelVersionId -ne '983ba43b-9b92-4db7-a0d2-d2cb0df24a7b' -or !$audit.currentScope -or !$audit.runFullySettled -or !$audit.exactPlannedLocations -or !$audit.exactPlannedAffectedCables -or $audit.locations.Count -ne 279 -or $audit.finalCableOutcomes.Count -ne 886){throw 'The audited run is incomplete or belongs to a different project or model.'}
    $auditScript=Join-Path $base 'scripts/gvl-stage4-reconcile.mjs'
    $currentLines=Get-Content -Encoding utf8 -Raw -LiteralPath $auditScript | docker exec -i -w /app wfc-test-app-api-1 node --input-type=module - --details
    if($LASTEXITCODE -ne 0){throw 'Read-only WFC recovery audit verification failed.'}
    $current=($currentLines -join [Environment]::NewLine) | ConvertFrom-Json
    $audit.PSObject.Properties.Remove('snapshotAt')
    $current.PSObject.Properties.Remove('snapshotAt')
    $auditSha=(Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
    if($ExpiredPairOnly){
        if($auditSha -cne '93811481fc98af3b035264dd9042d496b16ff788080463cfcd712725157afbcd'){throw 'This two-cable operation requires the original settled audit.'}
        if(!$current.currentScope -or $audit.project -cne $current.project -or $audit.actorId -cne $current.actorId -or $audit.modelVersionId -cne $current.modelVersionId -or $audit.registryRevision -ne $current.registryRevision -or $current.currentSavedHeads -ne 279){throw 'The owner, model or saved endpoint set differs from the original adjudication.'}
        $ids=@('47e68ec4-603a-4002-8dd1-7b011bb96024','b0979edb-3821-4a10-8911-fa8e7d0b9a7e')
        foreach($id in $ids){
            $before=@($audit.finalCableOutcomes | Where-Object cable_id -eq $id)
            $live=@($current.finalCableOutcomes | Where-Object cable_id -eq $id)
            if($before.Count -ne 1 -or $live.Count -ne 1 -or $before[0].impact_id -ne $live[0].impact_id -or $before[0].job_id -ne $live[0].job_id -or $before[0].proposal_id -ne $live[0].proposal_id){throw 'The original cable, impact or calculated proposal is no longer verifiable.'}
        }
    }elseif(($audit | ConvertTo-Json -Depth 100 -Compress) -cne ($current | ConvertTo-Json -Depth 100 -Compress)){throw 'The provided audit differs from the live closed WFC run. Capture the latest settled audit and rebuild.'}
}
$src=(Resolve-Path (Join-Path $base 'src')).Path
$shared=(Resolve-Path (Join-Path $base 'shared')).Path
@'
import {build} from 'esbuild';
import {copyFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const page='src/pages/GvlStage4Recovery';
const cfg='/tmp/gvl-recovery-check.json';
writeFileSync(cfg,JSON.stringify({extends:'/app/tsconfig.json',compilerOptions:{skipLibCheck:true,typeRoots:['/app/node_modules/@types'],types:['react','react-dom'],paths:{'@/*':['/app/src/*']}},include:[],files:['/app/node_modules/vite/client.d.ts','/app/'+page+'/main.tsx']}));
execFileSync('/app/node_modules/.bin/tsc',['--noEmit','-p',cfg],{stdio:'inherit'});
await build({entryPoints:[page+'/main.tsx'],outfile:'/out/recovery.js',bundle:true,minify:true,jsx:'automatic',platform:'browser',format:'esm',target:'es2022',alias:{'@':'/app/src'},define:{'process.env.NODE_ENV':'"production"','import.meta.env.VITE_API_URL':'"/"','import.meta.env.DEV':'false','import.meta.env.PROD':'true','import.meta.env.VITE_GVL244_VERIFIED_AUDIT_SHA256':JSON.stringify(process.argv[2]),'import.meta.env.VITE_GVL244_RECOVERY_MODE':JSON.stringify(process.argv[3])}});
copyFileSync(page+'/index.html','/out/index.html');
'@ | docker run --rm -i --read-only --tmpfs /tmp --network none --mount "type=bind,src=$src,dst=/app/src,readonly" --mount "type=bind,src=$shared,dst=/app/shared,readonly" --mount "type=bind,src=$($out.FullName),dst=/out" --entrypoint node wfc/ai-baseline-check:83bb75e --input-type=module - $auditSha $mode
if($LASTEXITCODE -ne 0){throw 'Recovery type-check or build failed.'}
$hashes=[ordered]@{}
foreach($asset in @('recovery.js','index.html')){
    $hashes[$asset]=(Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out.FullName $asset)).Hash.ToLowerInvariant()
}
if($Install){
    $container='wfc-test-app-web-1'
    $target="/usr/share/nginx/html/$route"
    docker exec $container mkdir -p $target
    if($LASTEXITCODE -ne 0){throw 'Could not create the isolated recovery page.'}
    foreach($asset in @('recovery.js','index.html')){
        $localPath=Join-Path $out.FullName $asset
        $digest=$hashes[$asset];$tmpFile="$target/$digest.tmp"
        docker cp $localPath "${container}:$tmpFile"
        if($LASTEXITCODE -ne 0){throw 'Asset transfer failed.'}
        $deployed=(docker exec $container sha256sum $tmpFile).Split()[0]
        if($deployed -ne $digest){throw 'Staged asset hash mismatch.'}
        docker exec $container mv -f $tmpFile "$target/$asset"
        if($LASTEXITCODE -ne 0){throw 'Page installation failed.'}
        $uri=if($asset -eq 'index.html'){"http://localhost:5181/$route/"}else{"http://localhost:5181/$route/$asset"}
        $http=[Net.Http.HttpClient]::new()
        try{$data=$http.GetByteArrayAsync($uri).GetAwaiter().GetResult();$actual=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($data)).ToLowerInvariant()}finally{$http.Dispose()}
        if($actual -ne $digest){throw 'Served asset differs from build.'}
    }
}
[pscustomobject]@{directory=$out.FullName;installed=[bool]$Install;auditSha=$auditSha;assetSha=$hashes}|ConvertTo-Json -Depth 5
