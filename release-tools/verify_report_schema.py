"""Finish the resumable public-sheet layout after the new server is healthy.

This deliberately runs outside deployment rollback: a partial layout must be
resumed by the new header-aware server, never by an older positional writer.
"""
import argparse
import json
from pathlib import Path
import time
from urllib.request import Request

from appscript_deploy import config,read_json,require

def reports_ready(reply):
    return reply.get('formattedResultsReady') is True and (reply.get('perTestResults') is not True or reply.get('perTestResultsReady') is True)

def verify(settings,build,read=read_json,pause=time.sleep,attempts=40,previous_build=None):
    def previous_response(reply):
        return (isinstance(previous_build,str) and bool(previous_build) and previous_build!=build
                and reply.get('ok') is True and reply.get('serverBuild')==previous_build)
    for attempt in range(attempts):
        ready=read(Request(settings['webAppUrl']+'?reports_check='+str(time.time_ns()),headers={'Cache-Control':'no-cache'}))
        # An edge can briefly serve the exact deployment we just replaced.
        # Wait with reads only; never initialize reports through the old code.
        if previous_response(ready):
            if attempt+1<attempts:pause(3)
            continue
        require(ready.get('ok') is True and ready.get('serverBuild')==build,'Unexpected server during spreadsheet migration: expected '+build+'; public build='+str(ready.get('serverBuild'))[:100])
        require(ready.get('formattedReports') is True and ready.get('intakeArchives') is True,'The deployed server lacks Excel reports')
        if reports_ready(ready):return {'status':'passed','serverBuild':build,'spreadsheetLayoutReady':True,'perTestResultsReady':ready.get('perTestResultsReady') is True}
        # The normal groups request runs the existing schema initializer under
        # its script lock; it never starts an intake or changes learning data.
        body={'action':'api','method':'GET','path':'/api/groups','body':{'initializeReports':True},'writtenProtocol':1,'choiceProtocol':2}
        reply=read(Request(settings['webAppUrl'],data=json.dumps(body).encode(),headers={'Content-Type':'application/json'},method='POST'))
        require(reply.get('code')=='BUSY' or reply.get('ok') is True and isinstance(reply.get('groups'),list),'Could not initialize spreadsheet reports')
        if reply.get('ok') is True:
            updated=read(Request(settings['webAppUrl']+'?reports_check='+str(time.time_ns()),headers={'Cache-Control':'no-cache'}))
            if not previous_response(updated):
                require(updated.get('ok') is True and updated.get('serverBuild')==build,'Server changed during spreadsheet migration')
                require(updated.get('formattedReports') is True and updated.get('intakeArchives') is True,'The deployed server lacks Excel reports')
                if reports_ready(updated):return {'status':'passed','serverBuild':build,'spreadsheetLayoutReady':True,'perTestResultsReady':updated.get('perTestResultsReady') is True}
        if attempt+1<attempts:pause(3)
    raise RuntimeError('Spreadsheet layout is still pending. The new server retains the migration backup; rerun release to resume it.')

def verify_deployment(settings,receipt,**options):
    # appscript_deploy apply replaces its plan with the successful health
    # receipt. Only that applied receipt may authorize the layout migration.
    require(receipt.get('status')=='passed' and receipt.get('api')==settings['apiVersion'],'The server deployment has not passed verification')
    build=receipt.get('serverBuild')
    require(isinstance(build,str) and bool(build),'The applied server receipt has no build identifier')
    previous=receipt.get('previousBuild') if receipt.get('deployed') is True else None
    return verify(settings,build,previous_build=previous,**options)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--receipt',required=True,type=Path);args=parser.parse_args()
    receipt=json.loads(args.receipt.read_text());print(json.dumps(verify_deployment(config(),receipt)))
