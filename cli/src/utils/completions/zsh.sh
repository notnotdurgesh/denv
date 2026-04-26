#compdef denv

local -a commands
commands=(
    'login:Authenticate with DenV'
    'init:Initialize local workspace'
    'status:Show workspace status'
    'use:Link project to current directory'
    'logout:Log out of DenV'
    'context:Manage project contexts'
    'secret:Manage secrets'
    'project:Manage projects'
    'run:Run command with secrets'
    'docker:Docker integration'
    'kubernetes:Kubernetes integration'
    'completion:Shell completion'
)

local -a secret_commands
secret_commands=(
    'set:Set a secret'
    'get:Get a secret'
    'list:List secrets'
    'pull:Pull secrets to .env'
    'push:Push .env to DenV'
    'delete:Delete a secret'
    'versions:Show secret versions'
    'rollback:Rollback secret version'
    'migrate:Migrate legacy secrets'
)

local -a project_commands
project_commands=(
    'create:Create a new project'
    'add-member:Add project member'
    'revoke-member:Revoke member access'
)

local -a docker_commands
docker_commands=(
    'build:Build Docker image with secrets'
    'run:Run container with secrets'
    'compose:Generate docker-compose with secrets'
    'manifest:Generate Dockerfile template'
)

local -a k8s_commands
k8s_commands=(
    'manifest:Generate Kubernetes manifests'
    'inject:Inject secrets into pod'
)

local -a context_commands
context_commands=(
    'list:List linked projects'
    'set:Set current project'
    'remove:Remove linked project'
    'env:Set default environment'
)

local -a completion_commands
completion_commands=(
    'install:Install completion to shell'
    'generate:Generate completion script'
)

local -a environments
environments=(
    'development'
    'staging'
    'production'
)

_arguments -C \
    '1: :->command' \
    '2: :->arg' \
    '3: :->arg2' \
    '4: :->arg3' \
    '--env:Environment:->environment' \
    '--project:Project ID or key:_files' \
    '--dry-run:Dry run mode' \
    '--offline:Use offline cache' \
    '--help:Show help'

case $state in
    command)
        _describe 'command' commands
        ;;
    arg)
        case $words[2] in
            secret)
                _describe 'secret command' secret_commands
                ;;
            project)
                _describe 'project command' project_commands
                ;;
            docker)
                _describe 'docker command' docker_commands
                ;;
            kubernetes|k8s)
                _describe 'k8s command' k8s_commands
                ;;
            context)
                _describe 'context command' context_commands
                ;;
            completion)
                _describe 'completion command' completion_commands
                ;;
        esac
        ;;
    arg2)
        case $words[2] in
            context)
                case $words[3] in
                    set|remove|env)
                        ;;
                esac
                ;;
        esac
        ;;
    environment)
        _describe 'environment' environments
        ;;
esac
