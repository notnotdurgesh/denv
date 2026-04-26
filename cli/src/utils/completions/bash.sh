#!/bin/bash
# denv bash completion

_denv_completion() {
    local cur prev opts
    COMPREPLY=()
    cur="${COMP_WORDS[COMP_CWORD]}"
    prev="${COMP_WORDS[COMP_CWORD-1]}"

    opts="login init status use logout context context list context set context remove context env secret secret set secret get secret list secret pull secret delete secret push secret versions secret rollback secret migrate secret cache project project create project add-member project revoke-member run completion completion install completion generate docker docker build docker run docker-compose kubernetes kubernetes manifest kubernetes inject run --help --env --project --dry-run --offline"

    case "${prev}" in
        denv)
            COMPREPLY=( $(compgen -W "${opts}" -- ${cur}) )
            return 0
            ;;
        --env)
            COMPREPLY=( $(compgen -W "development staging production" -- ${cur}) )
            return 0
            ;;
        --project)
            return 0
            ;;
        secret)
            COMPREPLY=( $(compgen -W "set get list pull push delete versions rollback migrate" -- ${cur}) )
            return 0
            ;;
        project)
            COMPREPLY=( $(compgen -W "create add-member revoke-member" -- ${cur}) )
            return 0
            ;;
        docker)
            COMPREPLY=( $(compgen -W "build run compose manifest" -- ${cur}) )
            return 0
            ;;
        kubernetes|k8s)
            COMPREPLY=( $(compgen -W "manifest inject" -- ${cur}) )
            return 0
            ;;
        completion)
            COMPREPLY=( $(compgen -W "install generate" -- ${cur}) )
            return 0
            ;;
        context)
            COMPREPLY=( $(compgen -W "list set remove env" -- ${cur}) )
            return 0
            ;;
        run)
            COMPREPLY=()
            return 0
            ;;
        *)
            ;;
    esac

    COMPREPLY=( $(compgen -W "${opts}" -- ${cur}) )
    return 0
}

complete -F _denv_completion denv
