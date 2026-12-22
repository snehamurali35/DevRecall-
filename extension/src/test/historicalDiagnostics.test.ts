import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { HistoricalDiagnostics } from "../ui/HistoricalDiagnostics";
import type { SemanticReviewJob, SemanticReviewResult } from "core" with { "resolution-mode": "import" };

suite("DevRecall historical diagnostics",() => {
    test("publishes method warning, preserves multiple decisions, clears on edit",async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(),"devrecall-diagnostic-"));
        const file = path.join(root,"RefundProcessor.java");
        const uri = vscode.Uri.file(file);
        const presenter = new HistoricalDiagnostics();
        try {
            await fs.writeFile(file,"class RefundProcessor {\n    void processRefund() {}\n}\n");
            const document = await vscode.workspace.openTextDocument(uri);
            const symbol = "demo.RefundProcessor#processRefund()";
            const location = {file,symbol,lineNumber:2};
            const job: SemanticReviewJob = {
                key:"one",snapshotKey:"snapshot",baselineKind:"legacy-citations-only",hasVisibleChange:true,
                evidence:[{id:"C1",kind:"current",text:"Lexical call: refund"}],
                decision:{id:"DEC-ui",category:"reliability",title:"Can refunds repeat?",reason:"Refund at most once",
                    source:{file:"RefundProcessor.java",symbol,fingerprint:"",patternId:"AI_DISCOVERED_CONCERN"},
                    condition:null,consequence:"Duplicate refund",status:"accepted"}
            };
            const result: SemanticReviewResult = {decisionId:job.decision.id,category:"reliability",
                status:"POTENTIAL_CONFLICT",explanation:"A possible duplicate call.",consequence:"Duplicate refund.",
                evidence:job.evidence,baselineKind:job.baselineKind};
            const diagnostics = () => vscode.languages.getDiagnostics(uri).filter(d => d.source === "DevRecall (AI)");
            assert.equal(await presenter.publish(root,job,result,location,undefined,async()=>true),true);
            assert.equal(diagnostics().length,1);
            assert.equal(diagnostics()[0].range.start.line,1);
            assert.equal(diagnostics()[0].range.start.character,4);
            assert.equal(diagnostics()[0].severity,vscode.DiagnosticSeverity.Warning);
            assert.equal(diagnostics()[0].code,"DEC-ui");
            assert.equal(await presenter.publish(root,{...job,key:"two"},result,location,undefined,async()=>true),true);
            assert.equal(diagnostics().length,2);
            // An unresolved condition change is shown; an ordinary UNKNOWN is not.
            const unknown: SemanticReviewResult = {...result,status:"UNKNOWN",consequence:undefined};
            assert.equal(await presenter.publish(root,{...job,key:"plain"},unknown,location,undefined,async()=>true),false);
            assert.equal(await presenter.publish(root,{...job,key:"review"},{...unknown,needsReview:true},location,undefined,async()=>true),true);
            assert.equal(diagnostics().length,3);
            presenter.reconcile(file,new Set(["one"]));
            assert.equal(diagnostics().length,1);
            assert.equal(await presenter.publish(root,{...job,key:"stale"},result,location,undefined,async()=>false),false);
            assert.equal(diagnostics().length,1);
            const edit = new vscode.WorkspaceEdit();
            edit.insert(uri,new vscode.Position(0,0),"// edit\n");
            await vscode.workspace.applyEdit(edit);
            assert.equal(diagnostics().length,0);
            await document.save();
        } finally {
            presenter.dispose();
            await fs.rm(root,{recursive:true,force:true});
        }
    });
});
